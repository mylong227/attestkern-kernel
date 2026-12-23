import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs';
import { FileLock } from '../../util/api/locks.ts';
import { dirname } from 'node:path';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryFact } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { MemoryFactPatch } from '../../../contracts/ports/memory/longTermMemory/memoryFactPatch.ts';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { Bm25Index } from '../../search/bm25Index.ts';
import { ArrayAt } from '../../../foundation/arrayAt.ts';
import { AtomicFileWriter } from '../../util/api/fileAccess.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { log } from '../../util/api/logging.ts';
import type { TextCodec } from './aesGcmTextCodec.ts';
import type { FileLongTermMemoryOptions } from "./fileLongTermMemory/fileLongTermMemoryOptions.ts";
import { MemoryGovernance } from './memoryGovernance.ts';
import { MemoryFactTrust } from './memoryFactTrust.ts';
import { SpacingEffect } from './spacingEffect.ts';
import {
TemporalFactGraph,
type TemporalConsolidateOptions,
type TemporalConsolidationReport,
type TemporalFactHit,
} from './temporalFactGraph.ts';
import { TimeDecay, type ScoredFact } from './timeDecay.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { FileLongTermMemoryOptions } from "./fileLongTermMemory/fileLongTermMemoryOptions.ts";

/**
 * @beta
 * 文件持久化长期记忆（#S28）：JSONL 落盘于 `<workspace>/.attestkern/longterm/memory.jsonl`，
 * 无第三方依赖、Node 20、Windows 可用。进程重启后自动重载；召回复用无第三方依赖 BM25 内核。
 *
 * 写入采用 append-only（每条事实一行），崩溃安全；损坏行启动时跳过不致命。
 * 索引按插入顺序维护，命中 `id` 即事实数组下标，与 BM25 文档下标对齐。
 *
 * 加密（#4.4 Vault 集成）：可注入 `codec`（默认恒等），每条事实行独立编码。
 * 因每条文本独立加密（随机 iv），append-only 不变量仍然成立，无需整文件重加密。
 *
 * 时间图（P2-1，**默认开启**）：内部维护 {@link TemporalFactGraph}，把可解析事实投影成
 * `subject-predicate-object` 事实卡；`recall` 同时取 BM25 命中与图命中并按 `factId` 合并
 * （`max(BM25, 图分)`，确定性；无图命中时分数与顺序与旧实现逐位一致），随后仍走原 `TimeDecay`。
 * 事实卡随 JSONL 持久化**重建**（构造时从 facts 重放，不额外落盘图）。抽取是**规则**而非语义解析，
 * 解析不出就不建边——边界见 `temporalFactGraph.ts` 的类注释。
 */
export class FileLongTermMemory implements LongTermMemoryPort {
  private readonly migratePlaintext: boolean;
  private readonly persistenceEnabled: boolean;
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'file-longterm'）。 */
  public readonly name = 'file-longterm';

  /** 事实数组（插入序；数组下标即 BM25 文档 id）。 */
  private facts: MemoryFact[] = [];
  private revision = '';
  private incomplete = false;
  private indexedScope: string | undefined;
  /** BM25 倒排索引（懒构建；脏时在下次召回前重建）。 */
  private bm25: Bm25Index | undefined;
  /** 脏标记：事实集变化（load/update/delete）后置真，触发索引重建。 */
  private dirty = false;
  /** 记忆时间图（默认启用；显式关闭时为 undefined，走纯 BM25 旧路径）。 */
  private readonly graph: TemporalFactGraph | undefined;
  /**
   * 间隔重复/遗忘曲线（R&D，**默认关**）：`ATTESTKERN_MEMORY_FORGETTING=1` 开启。
   * 开启后召回排序由「全局统一半衰期」升级为「每条独立稳定度 + 召回强化」
   * （机制与预注册边界见 `SpacingEffect` 类注释与 docs/NATURE_INSPIRED_RND_2026-10-27.md）；
   * 关闭时与旧行为逐位一致，且不写任何新字段。
   */
  private readonly spacing: boolean;
  /** 事实条数上限（0 = 不限）。 */
  private readonly maxFacts: number;
  /** 单次召回 token 预算（0 = 不限）。 */
  private readonly maxRecallTokens: number;
  /** 是否启用自动准入/provenance（`options.governance` 或 `ATTESTKERN_MEMORY_GOVERNANCE=1`）。 */
  private readonly governance: boolean;
  /** 适配器级强制作用域；所有读写/召回只触达该域（缺省不限制）。 */
  private readonly scopeId: string | undefined;

  /**
   * @param path JSONL 存储文件路径。
   * @param codec 每行文本编解码器（默认恒等；可注入 AES-GCM 加密编解码）。
   * @param halfLifeDays 时间衰减半衰期（天），召回重排用，默认 90。
   * @param clock 时钟函数（毫秒时间戳），测试可注入固定时钟，默认 Date.now。
   * @param untrustedPenalty 不可信来源事实的召回得分惩罚（0..1；默认 0.5，降低记忆投毒权重）。
   * @param temporalGraph 是否启用记忆时间图（P2-1，默认 true）；传 false 可完全回到纯 BM25 行为。
   * @param options 容量与召回预算（缺省 maxFacts=2000、maxRecallTokens=4000）。
   */
  public constructor(
    private readonly path: string,
    private readonly codec: TextCodec = { encode: (t) => t, decode: (t) => t },
    private readonly halfLifeDays: number = 90,
    private readonly clock: () => number = Date.now,
    private readonly untrustedPenalty: number = 0.5,
    temporalGraph: boolean = true,
    options: FileLongTermMemoryOptions = {},
  ) {
    this.persistenceEnabled = options.persist !== false;
    this.migratePlaintext = options.migratePlaintext === true;
    this.graph = temporalGraph ? new TemporalFactGraph() : undefined;
    this.spacing = adapterEnvironment.raw(ENV.memoryForgetting) === '1';
    this.maxFacts = Math.max(0, Math.floor(options.maxFacts ?? 2_000));
    this.maxRecallTokens = Math.max(0, Math.floor(options.maxRecallTokens ?? 4_000));
    this.governance =
      options.governance ??
      (adapterEnvironment.raw(ENV.memoryGovernance) === '0' ? false : true);
    this.scopeId = MemoryGovernance.scope(options.scopeId);
    this.refresh();
  }

  private stamp(): string {
    const stat = statSync(this.path, { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : '';
  }

  /** 文件由另一实例提交时，索引与事实一同重载。 */
  private refresh(): void {
    if (!this.persistenceEnabled) return;
    if (this.incomplete || ((this.revision || existsSync(this.path)) && this.stamp() !== this.revision)) {
      this.transact(() => undefined, true);
    }
  }

  /** 所有读改写共用文件锁。取得锁后再比版本，避免旧实例重写时丢掉别的会话的提交。 */
  private transact<T>(apply: (guard?: () => void) => T, reading = false): T {
    if (!this.persistenceEnabled) return apply();
    const parent = statSync(dirname(this.path), { throwIfNoEntry: false });
    if (parent && !parent.isDirectory()) {
      log.warn('memory.longterm.persist_failed', { path: this.path, error: '父路径不是目录' });
      return apply();
    }
    let result!: T;
    const acquired = new FileLock(this.path).withLock((guard) => {
      const current = this.stamp();
      if (current !== this.revision || this.incomplete) this.load(guard, current !== '');
      if (!reading && this.incomplete) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '记忆未完整读取，拒绝写入');
      const before = this.facts.slice();
      try {
        result = apply(guard);
        this.revision = this.stamp();
      } catch (error) {
        this.facts = before;
        this.dirty = true;
        this.graph?.rebuild(MemoryGovernance.scoped(before, this.scopeId), this.clock());
        throw error;
      }
    });
    if (!acquired) throw new AttestError(ErrorCode.INTERNAL_ERROR, '记忆文件写锁超时');
    return result;
  }

  private load(guard: () => void, present: boolean): void {
    const raw = present ? readFileSync(this.path, 'utf8') : '';
    this.facts = [];
    let total = 0;
    let failures = 0;
    let sampleError: string | undefined;
    let migrated = false;
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') {
        continue;
      }
      total += 1;
      try {
        let decoded: string;
        try {
          decoded = this.codec.decode(trimmed);
        } catch (error) {
          if (!this.migratePlaintext || !trimmed.startsWith('{')) throw error;
          decoded = trimmed;
          migrated = true;
        }
        const parsed: unknown = JSON.parse(decoded);
        // 2026-11-12 审计 P1：载入必须过形状守卫——一条「合法 JSON 但缺 text」的行会
        // 在 recall 派生索引处炸 `undefined.toLowerCase()`，让该实例的 recall 永久不可用
        // （崩溃点远离损坏行，排查方向误导）。形状守卫 → 坏行计 failures，与解码失败同口径。
        if (!FileLongTermMemory.isFactShape(parsed)) {
          failures += 1;
          sampleError ??= 'fact shape invalid (id/text/importance required)';
          continue;
        }
        // 2026-12-12 CR5 P2（R5-p23-7）：旧存档里可能存在「provenance=tool 但 trust 缺省/trusted」的
        // 行——载入时按唯一真源归一，避免执行档（回灌过滤/标签/召回罚分）把工具来源事实当可信。
        this.facts.push(this.governance ? MemoryFactTrust.unify(parsed) : parsed);
      } catch (error) {
        // 损坏行跳过不阻断启动，但**必须留痕**（2026-11-07 审计 P1-3）：
        // 密钥源变化会让整库行同时解不开，旧实现静默吞掉 ⇒「重启后记忆无声蒸发」。
        failures += 1;
        sampleError ??= ErrorMessage.of(error);
      }
    }
    this.incomplete = failures > 0;
    if (this.incomplete) {
      log.warn('memory.load.decode_failed', {
        path: this.path,
        total,
        failures,
        allFailed: failures === total,
        sampleError,
      });
    }
    this.dirty = true;
    if (migrated) {
      if (failures > 0) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '旧记忆存在损坏记录，拒绝覆盖原文件');
      this.persistAll(guard);
    }
    // 图不单独落盘：进程重启后从 JSONL 读回的事实**重放**而来，保证派生索引与事实同源。
    this.graph?.rebuild(MemoryGovernance.scoped(this.facts, this.scopeId), this.clock());
  }

  /** 写入一条持久事实（内存追加 + 落盘）。
   * @param fact 待写入的持久事实。
   * @returns 无返回值。
   */
  public remember(fact: MemoryFact): void {
    this.commitFact(fact, [], true);
  }

  /** 容量、准入和替换一起提交。未来生效的更正不能让此前的值提前失效。 */
  public commitFact(fact: MemoryFact, supersede: readonly string[], allowVolatile = false): 'stored' | 'evicted' | 'volatile' {
    const scopeId = this.resolveScope(fact.scopeId);
    if (scopeId === null) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MEMORY_SCOPE_MISMATCH');
    const target = scopeId === undefined ? fact : { ...fact, scopeId };
    const governed = this.governance ? MemoryGovernance.governed(target) : target;
    return this.transact((guard) => {
      const volatile = this.persistenceEnabled && !guard;
      if (volatile && !allowVolatile) return 'volatile';
      if (this.governance) {
        const admission = MemoryGovernance.admit(governed, MemoryGovernance.scoped(this.facts, scopeId));
        if (!admission.ok) throw new AttestError(ErrorCode.INTERNAL_ERROR, `MEMORY_REJECTED: ${String(admission.reason ?? 'unknown')}`);
      }
      const before = this.facts;
      this.facts = [...before, governed];
      this.dirty = true;
      const evicted = this.enforceCapacity(scopeId);
      const expiresAt = MemoryGovernance.replacementTime(governed);
      if (evicted && (!this.facts.includes(governed) ||
          (Date.parse(expiresAt) > this.clock() && before.some((old) =>
            old.scopeId === scopeId && supersede.includes(old.id) && !this.facts.includes(old))))) {
        this.facts = before;
        return 'evicted';
      }
      if (supersede.length > 0) {
        this.facts = this.facts.map((old) =>
          old.scopeId === scopeId && supersede.includes(old.id) && old.expiresAt === undefined
            ? { ...old, expiresAt } : old);
      }
      if (evicted || supersede.length > 0) {
        this.persistAll(guard);
      } else {
        if (guard) {
          const line = this.codec.encode(JSON.stringify(governed));
          guard();
          FileLongTermMemory.ensureTrailingNewline(this.path);
          appendFileSync(this.path, line + '\n', { mode: 0o600 });
        }
        this.graph?.ingest(governed, this.clock());
      }
      return volatile ? 'volatile' : 'stored';
    });
  }

  private static readonly isFactShape = Shape.objectOf({
    id: Shape.isString, text: Shape.isString, importance: Shape.isNumber,
  }) as (value: unknown) => value is MemoryFact;

  /** 崩溃留下的半截行必须隔离，不能截掉末尾恰好没有换行的完整记录。 */
  private static ensureTrailingNewline(path: string): void {
    if (!existsSync(path)) return;
    const size = statSync(path).size;
    if (size === 0) return;
    const fd = openSync(path, 'r+');
    try {
      const tail = Buffer.alloc(1);
      const read = readSync(fd, tail, 0, 1, size - 1);
      if (read === 1 && tail[0] !== 0x0a) {
        // `r+` 的文件位置在 0，**必须显式给偏移**：否则换行写到文件开头（把首字节覆盖掉）。
        writeSync(fd, '\n', size);
      }
    } finally {
      closeSync(fd);
    }
  }

  /** 最近一次读档是否完整。部分记录可查询，写入必须重新通过锁内解码。 */
  public get loadedCompletely(): boolean {
    this.refresh();
    return !this.incomplete;
  }

  /** 在作用域内构建索引并合并 BM25 与图命中，防止同名 ID 借用外域得分。 */
  public recall(query: string, k: number, scopeId?: string): readonly MemoryFact[] {
    this.refresh();
    const trimmed = query.trim();
    if (trimmed === '' || k <= 0 || this.facts.length === 0) {
      return [];
    }
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return [];
    const facts = MemoryGovernance.scoped(this.facts, effectiveScope);
    if (this.dirty || !this.bm25 || this.indexedScope !== effectiveScope) {
      this.bm25 = new Bm25Index();
      this.bm25.addDocuments(facts.map((fact) => Bm25Index.tokenize(fact.text)));
      this.indexedScope = effectiveScope;
      this.dirty = false;
    }
    const nowMs = this.clock();
    const scores = new Map<string, number>();
    const hits = this.bm25.search(Bm25Index.tokenize(trimmed), facts.length);
    for (const hit of hits) {
      const fact = facts[hit.id];
      if (fact !== undefined) {
        scores.set(fact.id, hit.score);
      }
    }
    if (this.graph !== undefined) {
      for (const hit of this.graphFor(this.graph, effectiveScope).recall(trimmed, nowMs)) {
        const bm25Score = scores.get(hit.factId);
        if (bm25Score === undefined || hit.score > bm25Score) {
          scores.set(hit.factId, hit.score);
        }
      }
    }
    // 按事实插入序构造候选：与 BM25 旧路径同分同序（BM25 旧命中序对同分也是插入序），排序稳定。
    const items: ScoredFact[] = [];
    for (const fact of facts) {
      if (fact.tombstonedAt !== undefined) continue;
      if (!MemoryGovernance.isVisibleAt(fact, nowMs)) continue;
      const score = scores.get(fact.id);
      if (score !== undefined) {
        items.push({ fact, score });
      }
    }
    // 间隔重复（R&D，默认关）：开启时排序升级为「每条独立稳定度 + 召回强化」，
    // 并对命中条目做一次批量强化写回（60 秒防重）；关闭时与旧行为逐位一致。
    if (this.spacing) {
      const { ranked, reinforcements } = SpacingEffect.rankWithSpacing(
        items,
        nowMs,
        k,
        this.untrustedPenalty,
      );
      if (reinforcements.length > 0) {
        const at = new Date(nowMs).toISOString();
        this.updateMany(
          reinforcements.map((entry) => {
            const fact = facts.find((f) => f.id === entry.id);
            const stability = SpacingEffect.reinforcedStability(
              // 竞态边界：强化候选来自同一 facts 快照，正常路径必有 fact；
              // 并发删除使 id 落空时按 0 稳定度兜底（仅影响该条稳定度，不影响召回）。
              /* v8 ignore next 1 */
              fact === undefined ? 0 : SpacingEffect.stabilityOf(fact),
              entry.retention,
            );
            const priorCount = fact?.recallCount ?? 0;
            return {
              id: entry.id,
              patch: {
                lastRecallAt: at,
                recallCount: priorCount + 1,
                stabilityDays: stability,
              },
            };
          }),
          effectiveScope,
        );
      }
      return this.boundByTokens(ranked);
    }
    return this.boundByTokens(
      TimeDecay.rankWithDecay(items, nowMs, this.halfLifeDays, k, this.untrustedPenalty),
    );
  }

  /** 在本次写入的作用域内选出淘汰对象，由调用者统一落盘。 */
  private enforceCapacity(scopeId: string | undefined): boolean {
    const scoped = MemoryGovernance.scoped(this.facts, scopeId);
    if (this.maxFacts <= 0 || scoped.length <= this.maxFacts) return false;
    const overflow = scoped.length - this.maxFacts;
    const victims = [...scoped]
      .sort(
        (a, b) =>
          a.importance - b.importance ||
          Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
          (a.id < b.id ? -1 : 1),
      )
      .slice(0, overflow);
    const remove = new Set(victims);
    this.facts = this.facts.filter((fact) => !remove.has(fact));
    log.warn('memory.capacity.evicted', { removed: remove.size, maxFacts: this.maxFacts });
    return true;
  }

  /**
   * 按单次召回 token 预算截断（字符数/4 粗估；首条永不因预算被丢）。
   * @param facts 已排序的召回结果。
   * @returns 预算内的事实序列。
   */
  private boundByTokens(facts: readonly MemoryFact[]): MemoryFact[] {
    if (this.maxRecallTokens <= 0) return [...facts];
    const out: MemoryFact[] = [];
    let used = 0;
    for (const fact of facts) {
      const cost = Math.ceil(fact.text.length / 4);
      if (out.length > 0 && used + cost > this.maxRecallTokens) break;
      out.push(fact);
      used += cost;
    }
    return out;
  }

  /** 全部事实。
   * @returns 全部事实列表（插入序）。
   */
  public all(scopeId?: string): readonly MemoryFact[] {
    const effectiveScope = this.resolveScope(scopeId);
    this.refresh();
    return effectiveScope === null ? [] : [...MemoryGovernance.scoped(this.facts, effectiveScope)];
  }

  /** 事实总数。 */
  public get count(): number {
    this.refresh();
    return MemoryGovernance.scoped(this.facts, this.scopeId).length;
  }

  /** 按 ID 取单条事实。
   * @param id 事实 id。
   * @returns 对应事实；不存在时为 undefined。
   */
  public get(id: string, scopeId?: string): MemoryFact | undefined {
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return undefined;
    this.refresh();
    return this.facts.find(
      (fact) => fact.id === id && (effectiveScope === undefined || fact.scopeId === effectiveScope),
    );
  }

  /** 编辑一条事实（内存 + 整文件原子重写）。
   * @param id 要编辑的事实 id。
   * @param patch 增量补丁（文本/主题/重要性可选；重要性夹紧到 1-5）。
   * @returns 是否编辑成功（id 不存在为 false）。
   */
  public update(id: string, patch: MemoryFactPatch): boolean {
    return this.updateMany([{ id, patch }]) === 1;
  }

  /** 批量编辑仅进行一次原子重写。 */
  public updateMany(
    patches: readonly { readonly id: string; readonly patch: MemoryFactPatch }[],
    scopeId?: string,
  ): number {
    const scope = this.resolveScope(scopeId);
    if (scope === null) return 0;
    return this.transact((guard) => {
      let changed = 0;
      for (const { id, patch } of patches) {
        const idx = this.facts.findIndex((fact) => fact.id === id && (scope === undefined || fact.scopeId === scope));
        if (idx === -1) continue;
        const current = ArrayAt.at(this.facts, idx);
        const next: MemoryFact = {
          ...current,
          ...(patch.text !== undefined ? { text: patch.text } : {}),
          ...(patch.topic !== undefined ? { topic: patch.topic } : {}),
          ...(patch.importance !== undefined
            ? { importance: Math.min(5, Math.max(1, Math.round(patch.importance))) }
            : {}),
          // 显式 `expiresAt: undefined` 表示清除失效时间 ⇒ 必须用 `in` 而不是 `!== undefined`。
          ...('expiresAt' in patch ? { expiresAt: patch.expiresAt } : {}),
          // 间隔重复记账字段（SpacingEffect 强化写回 / 管理 UI 手改）。
          ...(patch.lastRecallAt !== undefined ? { lastRecallAt: patch.lastRecallAt } : {}),
          ...(patch.recallCount !== undefined ? { recallCount: patch.recallCount } : {}),
          ...(patch.stabilityDays !== undefined ? { stabilityDays: patch.stabilityDays } : {}),
          ...('tombstonedAt' in patch ? { tombstonedAt: patch.tombstonedAt } : {}),
          ...('tombstoneReason' in patch ? { tombstoneReason: patch.tombstoneReason } : {}),
          ...(patch.text !== undefined && current.provenance !== undefined
            ? {
                provenance: {
                  ...current.provenance,
                  contentHash: MemoryGovernance.contentHash(patch.text),
                },
              }
            : {}),
        };
        this.facts[idx] = next;
        changed += 1;
      }
      if (changed > 0) this.persistAll(guard);
      return changed;
    });
  }

  /** 删除一条事实（内存 + 整文件原子重写）。
   * @param id 要删除的事实 id。
   * @returns 是否删除成功（id 不存在为 false）。
   */
  public delete(id: string): boolean {
    return this.transact((guard) => {
      const idx = this.facts.findIndex(
        (fact) => fact.id === id && (this.scopeId === undefined || fact.scopeId === this.scopeId),
      );
      if (idx === -1) {
        return false;
      }
      this.facts.splice(idx, 1);
      this.persistAll(guard);
      return true;
    });
  }

  /**
   * 墓碑（保留事实供审计/管理，但 recall 不再召回）。
   * @param id 事实 id。
   * @param reason 墓碑原因（可选）。
   * @returns 成功为 true（id 不存在为 false）。
   */
  public tombstone(id: string, reason = ''): boolean {
    return this.update(id, MemoryGovernance.tombstonePatch(reason, new Date(this.clock())));
  }

  /**
   * 巩固记忆时间图（P2-1）：合并同 s+p+o 重复边、关闭过期边并返回统计。
   *
   * **不删除任何事实**（`facts`/JSONL 原样保留；图只是派生索引）；显式关闭图时返回全零统计。
   * 详细语义见 {@link TemporalFactGraph.consolidate}。
   * @param nowMs 当前时刻（毫秒；缺省取注入时钟）。
   * @param options 巩固选项（默认剪除已关闭边）。
   * @returns 巩固统计。
   */
  public consolidate(
    nowMs: number = this.clock(),
    options: TemporalConsolidateOptions = {},
  ): TemporalConsolidationReport {
    this.refresh();
    if (this.graph === undefined) {
      return { before: 0, after: 0, merged: 0, expired: 0, pruned: 0, active: 0 };
    }
    return this.graph.consolidate(nowMs, options);
  }

  /**
   * 时间图召回信号（内部能力，供外层记忆装饰器合并到自己的召回里）。
   *
   * 为什么不进 `LongTermMemoryPort`：图是 FileLongTermMemory 的实现细节，端口保持窄契约；
   * 生产默认的 `ResonantFieldEngine.recall` 会探测本可选方法并按 `factId` 取 `max` 合并。
   * @param query 自然语言查询。
   * @param nowMs 当前时刻（毫秒）。
   * @returns 图命中列表（图关闭时为空数组）。
   */
  public temporalRecall(query: string, nowMs: number): readonly TemporalFactHit[] {
    this.refresh();
    return this.graph?.recall(query.trim(), nowMs) ?? [];
  }

  /** @param query 查询。@param k 条数。@param point 有效时间与认知时间。@returns 历史事实。 */
  public recallAt(
    query: string,
    k: number,
    point: { readonly asOfMs: number; readonly knowledgeMs?: number },
    scopeId?: string,
  ): readonly MemoryFact[] {
    this.refresh();
    if (this.graph === undefined) throw new AttestError(ErrorCode.NOT_SUPPORTED, '时点召回需要时间图');
    const effectiveScope = this.resolveScope(scopeId);
    if (effectiveScope === null) return [];
    const ids = this.graphFor(this.graph, effectiveScope).recallAt(query, point.asOfMs, point.knowledgeMs).map((hit) => hit.factId);
    return ids.flatMap((id) => {
      const fact = this.facts.find(
        (entry) => entry.id === id && (effectiveScope === undefined || entry.scopeId === effectiveScope),
      );
      return fact === undefined || !MemoryGovernance.isVisibleAt(fact, point.asOfMs, point.knowledgeMs) ||
        (fact.tombstonedAt !== undefined && Date.parse(fact.tombstonedAt) <= point.asOfMs) ? [] : [fact];
    }).slice(0, Math.max(0, k));
  }

  private graphFor(graph: TemporalFactGraph, scope: string | undefined): TemporalFactGraph {
    if (scope === this.scopeId) return graph;
    const scoped = new TemporalFactGraph();
    scoped.rebuild(MemoryGovernance.scoped(this.facts, scope), this.clock());
    return scoped;
  }

  /** 解析请求作用域：适配器钉住 scope 时，跨域请求返回 null（fail-closed）。 */
  private resolveScope(requested: string | undefined): string | undefined | null {
    requested = MemoryGovernance.scope(requested);
    if (this.scopeId === undefined) return requested;
    if (requested !== undefined && requested !== this.scopeId) return null;
    return this.scopeId;
  }

  /**
   * 记忆时间图句柄（诊断 / 管理 UI / 判据用）。
   * @returns 时间图实例；构造时显式关闭则为 undefined。
   */
  public get factGraph(): TemporalFactGraph | undefined {
    this.refresh();
    return this.graph;
  }

  /** 重写后从同一批可见事实重建时间图，避免淘汰或删除后复活旧边。 */
  private persistAll(guard: (() => void) | undefined): void {
    this.dirty = true;
    if (guard) {
      const lines = this.facts.map((fact) => this.codec.encode(JSON.stringify(fact))).join('\n') + '\n';
      guard();
      AtomicFileWriter.writeSync(this.path, lines, { mode: 0o600, durable: true });
    }
    this.graph?.rebuild(MemoryGovernance.scoped(this.facts, this.scopeId), this.clock());
  }
}
