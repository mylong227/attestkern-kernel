/**
 * 哈希链晋升台账（GEE Kernel v1 · ⑤ snapshotBefore 环 + 第七环「回滚」的存储面，ADR-0008）。
 *
 * 「治理化自进化」的机制本体：**无快照不晋升、按 seq 可还原**——外部自进化系统
 * （DGM / OpenEvolve / ShinkaEvolve）均无「晋升可还原」语义，本台账把目标架构不变式
 * S3（无快照不晋升、无台账不生效）钉成机制。
 *
 * 链算法复用 `util/hashChain`（与审计链 / 遥测链同源算法，防口径漂移），但**语义独立**：
 * 本链记「技能表状态变化」的操作史（snapshot / promote / rollback），与「人/系统动作」
 * 证据链（AuditSink）互不污染（ADR-0008 替代方案决策）。
 *
 * **分隔符 `'|'`（刻意区别于两条既有链）**：审计链 NUL、遥测链空格（均为历史既定、不可改）；
 * 本链无历史包袱，取 `'|'` 保持三条链的哈希空间互不相干。golden 哈希由判据测试钉死。
 *
 * 落盘：JSONL append-only（每行一条 `PromotionLedgerEntry`），构造时从文件末尾续链，
 * 跨进程重启可续。**篡改检出**：载入后 `verify()` 重算全链比对——链断裂（中间条目被改/删）
 * 时 `verify()` 红，且**一切写入抛错**（fail-closed：断链上追加 = 制造第二本假账）。
 *
 * 观测：每次入链发 `evolution.ledger.appended`（seq/action），回滚发 `evolution.ledger.rollback`
 * （seq→快照 / 还原条数）——观测回调可注入、失败只告警（观测不是治理边界）。
 *
 * @maturity L1 — 快照/还原/篡改检出/重启续链判据钉死；多进程并发写未处理（单进程口径）
 * @maturityEvidence tests/unit/hashChainPromotionLedger.test.ts
 */
import {
  existsSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { HashChain } from '../util/hashChain.ts';
import { DurableJsonlAppender } from '../util/durableJsonlAppender.ts';
import { PathLock } from '../util/pathLock.ts';
import { DigestEquals } from '../util/digestEquals.ts';
import { log } from '../util/logger.ts';
import { JsonlLines } from '../util/jsonlLines.ts';
import type { Skill } from '../skill/skill.ts';
import type {
  PromotionLedgerEntry,
  PromotionLedgerPort,
  PromotionLedgerVerifyReport,
  PromotionRecord,
  SkillRestorePlan,
} from '../../contracts/ports/runtime/evolution.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 链分隔符（见模块注释：与审计 NUL / 遥测空格刻意区分）。 */
const SEP = '|';

/**
 * 台账观测回调（EVOLVIX_SPEC §观测行 声明的 `evolution.ledger.*` 注入点）：
 * 空实现即静音；缺省写共享 logger。观测**尽力而为**——回调抛错不得连累治理写入。
 */
export type LedgerObserver = (msg: string, fields: Record<string, unknown>) => void;

/** 台账选项。 */
export interface HashChainPromotionLedgerOptions {
  /** 直接指定落盘文件路径（优先于 `dir`；缺省两者 = 纯内存链，不落盘）。 */
  readonly path?: string | undefined;
  /** 落盘目录（落盘为 `<dir>/ledger.jsonl`）。 */
  readonly dir?: string | undefined;
  /** ISO 时间戳注入点（缺省取当前时间；测试注入固定时钟保证确定性）。 */
  readonly now?: (() => string) | undefined;
  /** 观测回调（缺省 = 共享 logger；测试注入采集器以钉死观测行口径）。 */
  readonly observer?: LedgerObserver | undefined;
  /**
   * HMAC 密钥（可选，2026-11-07 审计 P1-15）：给出后链哈希升级为
   * `HMAC-SHA256(key, …)`，改写/重放整链需要密钥（裸 SHA256 链任何人都能重算）。
   *
   * **key 是链的属性**：写入与校验必须同 key；对已用裸 SHA256 落盘的旧链启用 HMAC
   * 会当场判「哈希不匹配」（fail-closed），旧链应继续无 key 使用或重新建账。
   */
  readonly hmacKey?: string | undefined;
}

/** 待入链条目草稿（链字段由台账计算）。 */
interface EntryDraft {
  readonly ts: string;
  readonly action: PromotionLedgerEntry['action'];
  readonly skills?: readonly Skill[] | undefined;
  readonly promoted?: { readonly name: string; readonly source: string } | undefined;
  readonly rollbackTo?: number | undefined;
}

/** 哈希链晋升台账：JSONL 追加 + 快照/晋升/回滚三型条目 + 篡改检出。 */
export class HashChainPromotionLedger implements PromotionLedgerPort {
  /** 落盘路径（undefined = 纯内存链）。 */
  private readonly path: string | undefined;
  /** ISO 时间戳注入点。 */
  private readonly now: () => string;
  /** 观测回调（`evolution.ledger.*` 观测行的去向）。 */
  private readonly observe: LedgerObserver;
  /** 内存镜像（落盘模式只保留最近 `HOT_WINDOW` 条；纯内存模式保留全链；resync 时整体重放）。 */
  private entries: PromotionLedgerEntry[] = [];
  /** 全链条数（落盘模式下不依赖内存数组长度）。 */
  private count = 0;
  /** 链尾哈希（下一个条目的 prev）。 */
  private lastHashValue: string = HashChain.GENESIS;
  /**
   * 落盘模式的内存热窗口（2026-11-10 信息保全）。
   *
   * 历史条目（含 snapshot 的全量技能表）完整在 JSONL；`list()`/`verify()`/`rollback()`
   * 需要旧条目时流式读档，内存只保留最近窗口。
   */
  private static readonly HOT_WINDOW = 16;
  /** 载入时检出的断链（断链上的一切写入 fail-closed 抛错）。 */
  private broken: PromotionLedgerVerifyReport | undefined;
  /** HMAC 密钥（undefined = 裸 SHA256 链；见选项说明）。 */
  private readonly hmacKey: string | undefined;
  /**
   * 持久化写入器（2026-11-12 审计 P1：追加式账本统一 fsync + 撕裂尾行自愈）。
   * 内存路径（`path === undefined`）为 undefined。
   */
  private readonly appender: DurableJsonlAppender | undefined;
  /**
   * 跨进程写入锁（2026-11-12 审计：多进程并发 emit 会各自成链并在下次 verify 互相判死；
   * emit 全程持锁 + 锁内检测文件增长并重放，两进程不再写出交错的假账）。
   * 内存路径为 undefined。
   */
  private readonly emitLock: PathLock | undefined;
  /** 上次 load 时的文件字节数（emit 时据此检测其他进程的追加并重放）。 */
  private loadedSize = -1;

  /**
   * @param opts 落盘路径 / 目录 / 时间戳注入点 / 观测回调（缺省各取保守默认）
   */
  public constructor(opts: HashChainPromotionLedgerOptions = {}) {
    this.now = opts.now ?? ((): string => new Date().toISOString());
    this.observe = opts.observer ?? ((msg, fields) => log.info(msg, fields));
    this.hmacKey = opts.hmacKey;
    this.path = opts.path ?? (opts.dir !== undefined ? join(opts.dir, 'ledger.jsonl') : undefined);
    if (this.path !== undefined) {
      this.appender = new DurableJsonlAppender(this.path);
      this.emitLock = new PathLock(this.path);
      // 读路径前自愈：load 先于任何 append，残行不先修会被当坏行置 broken。
      this.appender.repairSync();
      if (existsSync(this.path)) {
        this.load(this.path);
      }
    }
  }

  /**
   * 晋升前快照：当前技能表全量入链（深拷贝；此后外部改动不影响快照）。
   * @param skills 当前技能表（如 `SkillPort.list()`）
   * @returns 该快照条目的 seq（回滚定位锚点）
   * @throws 链已断裂时抛错（fail-closed，断链上不写）
   */
  public snapshotBefore(skills: readonly Skill[]): number {
    return this.emit({ ts: this.now(), action: 'snapshot', skills: structuredClone(skills) });
  }

  /**
   * 追加一条记录（晋升或治理变更）。
   *
   * 治理变更（`action: 'governance'`）与晋升**同链不同动作**：链的规范化形状不变（动作本就参与哈希），
   * 故既有链的哈希空间逐字节不变，老台账文件仍可验签。
   * @param promotion 记录（名 + 来源；`action` 缺省 `promote`）
   * @returns 该条目的 seq
   * @throws 链已断裂时抛错（fail-closed）
   */
  public append(promotion: PromotionRecord): number {
    return this.emit({
      ts: promotion.ts ?? this.now(),
      action: promotion.action ?? 'promote',
      promoted: { name: promotion.name, source: promotion.source },
    });
  }

  /**
   * 还原到指定快照：定位 `seq` 处（或其之前最近）的 snapshot 条目，产出还原计划
   * （目标技能表全量深副本），并把本次回滚本身入链（治理事件不隐身）。
   * @param seq 回滚目标快照的 seq
   * @returns 还原计划（apply 由调用方执行：表内 replace、快照外新增者 remove）
   * @throws 链已断裂，或定位不到 snapshot（seq 非法 / 链中无快照）时抛错（fail-closed，绝不静默空还原）
   */
  public rollback(seq: number): SkillRestorePlan {
    const snapshot =
      this.path === undefined
        ? HashChainPromotionLedger.snapshotAt(this.entries, seq)
        : this.snapshotAtFile(seq);
    if (snapshot === undefined) {
      throw new Error(KernelTexts.get('hashChainPromotionLedger.rollback.error.1', { arg0: String(seq) }));
    }
    const skills = structuredClone(snapshot.skills ?? []);
    this.emit({ ts: this.now(), action: 'rollback', rollbackTo: snapshot.seq, skills });
    this.notify('evolution.ledger.rollback', {
      seq: snapshot.seq,
      rollbackTo: snapshot.seq,
      restored: skills.length,
    });
    return { seq: snapshot.seq, skills };
  }

  /**
   * 在某条目集合里找 `seq` 之前（含）最近的 snapshot。
   * @param entries 条目集合（按 seq 升序）。
   * @param seq 目标 seq。
   * @returns 命中的 snapshot 条目；无则 undefined。
   */
  private static snapshotAt(
    entries: readonly PromotionLedgerEntry[],
    seq: number,
  ): PromotionLedgerEntry | undefined {
    let snapshot: PromotionLedgerEntry | undefined;
    for (const entry of entries) {
      if (entry.seq > seq) break;
      if (entry.action === 'snapshot') snapshot = entry;
    }
    return snapshot;
  }

  /**
   * 从存档流式定位 `seq` 之前最近的 snapshot（内存只留命中的那一条）。
   * @param seq 目标 seq。
   * @returns 命中的 snapshot 条目；无则 undefined。
   */
  private snapshotAtFile(seq: number): PromotionLedgerEntry | undefined {
    let snapshot: PromotionLedgerEntry | undefined;
    JsonlLines.forEach(this.path!, (raw) => {
      if (raw.trim() === '') return;
      // 2026-11-13 二轮审查 P1：撕裂自愈标记必须与 load() 同口径跳过（第二个读者
      // 不跳会让 verify()/rollback 永久红——正是 M48 要消灭的形态）。
      if (DurableJsonlAppender.isTombstone(raw)) return;
      let entry: PromotionLedgerEntry;
      try {
        entry = JSON.parse(raw) as PromotionLedgerEntry;
      } catch {
        return; // 坏行由 verify()/load 的 broken 状态负责暴露
      }
      if (entry.seq > seq) return;
      if (entry.action === 'snapshot') snapshot = entry;
    });
    return snapshot;
  }

  /**
   * 链完整性校验（重算全链哈希 + 前驱连续性比对）。
   * @returns 完整性报告（空链恒 ok；载入时检出截断/断链则如实回报该状态）
   */
  public verify(): PromotionLedgerVerifyReport {
    if (this.broken !== undefined) {
      return this.broken;
    }
    if (this.path === undefined) {
      return this.verifyEntries(this.entries);
    }
    // 落盘模式：流式重算全链（内存 O(1)），避免为了校验把历史快照全部载入。
    let prev: string = HashChain.GENESIS;
    let count = 0;
    let failure: PromotionLedgerVerifyReport | undefined;
    try {
      JsonlLines.forEach(this.path, (raw) => {
        if (failure !== undefined || raw.trim() === '') return;
        // 撕裂自愈标记与 load() 同口径跳过（二轮审查 P1）。
        if (DurableJsonlAppender.isTombstone(raw)) return;
        let entry: PromotionLedgerEntry;
        try {
          entry = JSON.parse(raw) as PromotionLedgerEntry;
        } catch {
          failure = {
            ok: false,
            count,
            brokenAt: count,
            reason: KernelTexts.get('hashChainPromotionLedger.load.reason.1', { arg0: String(count + 1) }),
          };
          return;
        }
        count += 1;
        const report = HashChainPromotionLedger.checkEntry(entry, prev, count, this.hmacKey);
        if (report !== undefined) {
          failure = report;
          return;
        }
        prev = entry.hash;
      });
    } catch (error) {
      return {
        ok: false,
        count,
        brokenAt: count,
        reason: KernelTexts.get('hashChainPromotionLedger.load.reason.1', { arg0: String(count + 1) }),
      };
    }
    return failure ?? { ok: true, count };
  }

  /**
   * 校验内存条目集合（纯内存模式）。
   * @param entries 条目集合。
   * @returns 完整性报告。
   */
  private verifyEntries(entries: readonly PromotionLedgerEntry[]): PromotionLedgerVerifyReport {
    let prev: string = HashChain.GENESIS;
    let count = 0;
    for (const entry of entries) {
      count += 1;
      const report = HashChainPromotionLedger.checkEntry(entry, prev, count, this.hmacKey);
      if (report !== undefined) return report;
      prev = entry.hash;
    }
    return { ok: true, count: entries.length };
  }

  /**
   * 校验单条（prev 连续 + 哈希重算），两种模式共用。
   * @param entry 条目。
   * @param prev 期望前驱哈希。
   * @param seq 期望序号（报告用）。
   * @param hmacKey 可选 HMAC 密钥。
   * @returns 失败报告；通过时 undefined。
   */
  private static checkEntry(
    entry: PromotionLedgerEntry,
    prev: string,
    seq: number,
    hmacKey: string | undefined,
  ): PromotionLedgerVerifyReport | undefined {
    // 2026-11-11 审计 P1：`seq` 不在 canonicalOf 的哈希正文里，而它正是 rollback 的定位锚点
    // （`snapshotAtFile` 用 `entry.seq > seq` 过滤）。因此必须在这里核对「第几条记录就必须写
    // 第几个 seq」——否则把某一行的 seq 改小，哈希仍逐条自洽、verify() 继续绿，而
    // rollback(N) 会把更晚的（被改号的）快照当成 N 还原，审计记录却声称回到了 N。
    // 连续性检查同时覆盖内存模式（verifyEntries 传运行序号）。
    if (entry.seq !== seq) {
      return {
        ok: false,
        count: seq,
        brokenAt: entry.seq,
        reason: KernelTexts.get('hashChainPromotionLedger.verify.reason.3', {
          arg0: String(entry.seq),
          arg1: String(seq),
        }),
      };
    }
    if (!DigestEquals.same(entry.prev, prev)) {
      return {
        ok: false,
        count: seq,
        brokenAt: entry.seq,
        reason: KernelTexts.get('hashChainPromotionLedger.verify.reason.1', { arg0: String(entry.seq) }),
      };
    }
    const expected = HashChain.hash(
      prev,
      HashChainPromotionLedger.canonicalOf(entry),
      SEP,
      hmacKey,
    );
    if (!DigestEquals.same(entry.hash, expected)) {
      return {
        ok: false,
        count: seq,
        brokenAt: entry.seq,
        reason: KernelTexts.get('hashChainPromotionLedger.verify.reason.2', { arg0: String(entry.seq) }),
      };
    }
    return undefined;
  }

  /**
   * 条目快照（只读副本；`status` 类观测/CLI 报告用——不暴露可变内部态）。
   * @returns 全链条目（按 seq 升序）
   */
  public list(): readonly PromotionLedgerEntry[] {
    if (this.path === undefined) {
      return [...this.entries];
    }
    // 落盘模式：按请求流式读出全链（调用方明确要全量快照时才付这份内存）。
    const all: PromotionLedgerEntry[] = [];
    JsonlLines.forEach(this.path, (raw) => {
      if (raw.trim() === '') return;
      // 撕裂自愈标记与 load() 同口径跳过（二轮审查 P1），不得当业务条目返回。
      if (DurableJsonlAppender.isTombstone(raw)) return;
      try {
        all.push(JSON.parse(raw) as PromotionLedgerEntry);
      } catch {
        // 截断/手改：保留可解析前缀供取证；verify() 会红，写入已被 broken 拦截。
      }
    });
    return all;
  }

  /** 内存中保留的条目数（落盘模式应恒 ≤ 热窗口；观测/判据用）。 */
  public cachedCount(): number {
    return this.entries.length;
  }

  /**
   * 规范化正文（固定键序，不含 prev/hash 自身——它们是被保护对象）。
   * @param entry 台账条目
   * @returns 可参与哈希的规范化 JSON 字符串
   */
  private static canonicalOf(entry: PromotionLedgerEntry): string {
    return JSON.stringify({
      ts: entry.ts,
      action: entry.action,
      skills: entry.skills ?? null,
      promoted: entry.promoted ?? null,
      rollbackTo: entry.rollbackTo ?? null,
    });
  }

  /**
   * 按台账口径**重算**某条目的哈希（**公开**：治理台逐行独立复核要用同一个口径）。
   *
   * 为什么公开而不是让调用方自己实现一份：口径复制一份 ⇒ 两处漂移 ⇒ 「独立复核」变成
   * 两个都错或互相掩盖。这里给的是**同一实现**，独立性体现在"调用方自己决定何时重算、
   * 与谁比较"（例如逐行比对、与 `prev` 做链式连接检查），而不是重写一遍哈希算法。
   * @param entry 台账条目
   * @param hmacKey 可选 HMAC 密钥（台账启用 HMAC 时复核方必须给同一 key）
   * @returns 十六进制哈希
   */
  public static hashOf(entry: PromotionLedgerEntry, hmacKey?: string): string {
    return HashChain.hash(entry.prev, HashChainPromotionLedger.canonicalOf(entry), SEP, hmacKey);
  }

  /**
   * 入链一条草稿：算 seq/prev/hash → 内存镜像 → 逐条 append 落盘。
   * @param draft 条目草稿
   * @returns 该条目 seq
   * @throws 链已断裂，或落盘失败时抛错（fail-closed：写不进盘的台账视为不可用）
   */
  private emit(draft: EntryDraft): number {
    if (this.broken !== undefined) {
      throw new Error(KernelTexts.get('hashChainPromotionLedger.emit.error.1', { arg0: String(this.broken.brokenAt) }));
    }
    // 持久化路径全程持锁（跨进程）：锁内先检测文件增长（另一进程 append 过）并重放，
    // 再算 seq/prev —— 否则两进程的内存链互相不知情，交错追加在下次 verify 互相判死。
    if (this.emitLock === undefined) {
      return this.emitUnlocked(draft);
    }
    this.emitLock.acquire();
    try {
      this.resyncIfGrew();
      return this.emitUnlocked(draft);
    } finally {
      this.emitLock.release();
    }
  }

  /**
   * 文件比上次 load 时增长（另一进程追加过）⇒ 重放历史链后再继续。
   * @returns 无返回值（void）
   */
  private resyncIfGrew(): void {
    if (this.path === undefined || !existsSync(this.path)) return;
    const size = statSync(this.path).size;
    if (size === this.loadedSize) return;
    this.entries = [];
    this.broken = undefined;
    // 锁内读路径：另一进程可能正撕裂（半截写入后崩溃）——重放前自愈。
    this.appender?.repairSync();
    this.load(this.path);
  }

  /**
   * 无锁入链（emit 的锁内主体；内存路径直接调用）。
   * @param draft 条目草稿
   * @returns 该条目 seq
   * @throws 链已断裂，或落盘失败时抛错（fail-closed：写不进盘的台账视为不可用）
   */
  private emitUnlocked(draft: EntryDraft): number {
    if (this.broken !== undefined) {
      throw new Error(KernelTexts.get('hashChainPromotionLedger.emit.error.1', { arg0: String(this.broken.brokenAt) }));
    }
    const seq = this.count + 1;
    const prev = this.lastHashValue;
    const base: PromotionLedgerEntry = {
      seq,
      ts: draft.ts,
      action: draft.action,
      skills: draft.skills,
      promoted: draft.promoted,
      rollbackTo: draft.rollbackTo,
      prev,
      hash: '',
    };
    // 规范化正文不含 prev/hash 自身（被保护对象）；hash 空串占位不参与 canonical（字段被排除）。
    const entry: PromotionLedgerEntry = {
      ...base,
      hash: HashChain.hash(
        prev,
        HashChainPromotionLedger.canonicalOf(base),
        SEP,
        this.hmacKey,
      ),
    };
    // 先落盘再推进内存链（写失败则链不前进，避免内存/磁盘分叉）。
    this.flush(entry);
    this.entries.push(entry);
    this.count = seq;
    this.lastHashValue = entry.hash;
    while (this.entries.length > HashChainPromotionLedger.HOT_WINDOW) {
      this.entries.shift();
    }
    this.notify('evolution.ledger.appended', { seq, action: entry.action });
    return seq;
  }

  /**
   * 发观测行（尽力而为：回调抛错只告警，绝不连累治理写入——观测不是治理边界）。
   * @param msg 观测行名（`evolution.ledger.*`）
   * @param fields 观测字段
   * @returns 无返回值（void）
   */
  private notify(msg: string, fields: Record<string, unknown>): void {
    try {
      this.observe(msg, fields);
    } catch (err) {
      log.warn('evolution.ledger.observe.failed', { msg, error: String(err) });
    }
  }

  /**
   * 逐条追加落盘（目录不存在则创建）。
   * @param entry 已入链条目
   * @returns 无返回值（void）
   */
  private flush(entry: PromotionLedgerEntry): void {
    if (this.path === undefined || this.appender === undefined) return;
    try {
      // 账本是不可重建的治理证据：追加后 fsync（DurableJsonlAppender 内建），掉电后不能
      // 留下"内存有、盘上没有"的链；撕裂尾行由写入器自愈（tombstone + load 跳过）。
      this.appender.appendSync(JSON.stringify(entry));
    } catch (err) {
      // 未推进内存态（emit 在 flush 成功后才 push/count），无需回滚。
      throw new Error(KernelTexts.get('hashChainPromotionLedger.flush.error.1', { arg0: String(err) }));
    }
  }

  /**
   * 从文件载入历史链（逐行解析 + 全链校验；断链**不抛**，置 `broken` 后由 verify 暴露、写入拦截）。
   * @param path 台账文件路径
   * @returns 无返回值（void）
   */
  private load(path: string): void {
    let prev: string = HashChain.GENESIS;
    let count = 0;
    let failure: PromotionLedgerVerifyReport | undefined;
    try {
      JsonlLines.forEach(path, (raw) => {
        if (failure !== undefined || raw.trim() === '') return;
        // 撕裂尾行自愈标记：如实跳过，不当台账条目解析。
        if (DurableJsonlAppender.isTombstone(raw)) return;
        let entry: PromotionLedgerEntry;
        try {
          entry = JSON.parse(raw) as PromotionLedgerEntry;
        } catch {
          // 截断/手改：保留可解析前缀（热窗口），置 broken 后由 verify() 暴露、写入拦截——
          // 绝不静默重置历史（那等于帮篡改者销账）。
          failure = {
            ok: false,
            count,
            brokenAt: this.entries.at(-1)?.seq,
            reason: KernelTexts.get('hashChainPromotionLedger.load.reason.1', { arg0: String(count + 1) }),
          };
          return;
        }
        count += 1;
        const report = HashChainPromotionLedger.checkEntry(entry, prev, count, this.hmacKey);
        if (report !== undefined) {
          failure = report;
          return;
        }
        prev = entry.hash;
        this.entries.push(entry);
        while (this.entries.length > HashChainPromotionLedger.HOT_WINDOW) {
          this.entries.shift();
        }
      });
    } catch {
      failure = {
        ok: false,
        count,
        brokenAt: this.entries.at(-1)?.seq,
        reason: KernelTexts.get('hashChainPromotionLedger.load.reason.1', { arg0: String(count + 1) }),
      };
    }
    this.count = count;
    this.lastHashValue = prev;
    // 2026-11-13 二轮审查 P2：记录载入时刻文件大小——resyncIfGrew 据此判定「另一进程
    // 追加过」，避免每次 emit 全量重放（O(n²) 性能悬崖）。
    try {
      this.loadedSize = statSync(path).size;
    } catch {
      this.loadedSize = -1;
    }
    if (failure !== undefined) {
      this.broken = failure;
    }
  }
}
