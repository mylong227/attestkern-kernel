/**
 * 回执链实现（M5 立信核心）：单 issuer 线性链，`payloadHash = SHA256(utf8(JCS(payload)))`，
 * 每条 `previousReceiptHash` = 追加时刻链尾（创世 = 64 个 '0'）。进程内并发由 promise 队列
 * 序列化，跨进程由文件锁 + 追加前与存档对齐；signer/anchor 未注入时如实为 null/空数组。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { ActionReceipt, ReceiptAnchor, ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
ReceiptAppendRequest,
ReceiptChainPort,
} from '../../contracts/ports/receipts/receiptChainPort.ts';
import type { ReceiptAction, ReceiptPayload } from '../../contracts/ports/receipts/receiptPayload.ts';
import type { ReceiptChainSummary } from '../../contracts/ports/receipts/receiptSummary/receiptChainSummary.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { DurableJsonlAppender } from '../util/api/jsonl.ts';
import { AsyncFileLock } from '../util/api/locks.ts';
import { HashChain } from '../util/api/chain.ts';
import { JsonlLines } from '../util/api/lines.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { ReceiptChainOptions } from "./receiptChain/receiptChainOptions.ts";
import { ReceiptPrefixSignature } from "./receiptChain/receiptPrefixSignature.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
export type { ReceiptChainOptions } from "./receiptChain/receiptChainOptions.ts";
export type { ReceiptSigner } from "./receiptChain/receiptSigner.ts";

/** 回执链（实例 = 一条 issuer 线性链；静态 = 全链共享的哈希约定）。 */
export class ReceiptChain implements ReceiptChainPort {
  private readonly lines = new JsonlLines();
  /** 全零创世哈希（对齐 draft-marques-asqav-compliance-receipts 的创世定义；与 HashChain 同源）。 */
  public static readonly GENESIS: string = HashChain.GENESIS;

  /**
   * 回执信封形状（落盘/读盘的**结构守卫**）。
   *
   * 为什么必须有它（2026-12-11 CR）：此前三处都写 `JSON.parse(...) as ActionReceipt`，
   * 合法 JSON 但缺 `payload` 的残行会以裸 `TypeError` 穿出（违反「问题码机读」），
   * 而坏链恰恰是攻击者最容易构造的输入。结构不合即 STORAGE_CORRUPT，拒绝续写。
   */
  private static readonly RECEIPT_SHAPE = Shape.objectOf({
    payload: Shape.objectOf({
      receiptId: Shape.isString,
      issuerId: Shape.isString,
      sessionId: Shape.isString,
      seq: Shape.isNonNegativeInt,
      timestamp: Shape.isString,
      previousReceiptHash: Shape.isString,
      action: Shape.isObject,
    }),
    signature: Shape.nullable(Shape.isObject),
    anchors: Shape.arrayOf(Shape.isObject),
  });

  /** 计算回执载荷哈希（全链的链接字节；收证方用同一函数重算）。 */
  public static hashOf(payload: ReceiptPayload): string {
    return EnvelopeSignature.digest(payload);
  }

  /**
   * 内存热窗口（持久化模式下只保留最近 N 条回执）。
   *
   * 2026-11-10 信息保全：全链仍完整落在 JSONL（`persistPath`），内存只留热窗口；
   * `export()` 从存档重放全链（导出本身就是一次性交付，允许瞬时物化）。
   */
  public static readonly DEFAULT_HOT_WINDOW = 256;

  private readonly receipts: ActionReceipt[] = [];
  /** 全链条数（含已移出热窗口的）。 */
  private count = 0;
  /** 链尾 payloadHash。 */
  private lastHash: string = ReceiptChain.GENESIS;
  /** 持久化超长链时保留的热窗口大小（仅 `persistPath` 存在时生效）。 */
  private readonly hotWindow: number;
  /** 全链存档路径（可选；提供后内存有界、导出从存档重放）。 */
  private readonly persistPath: string | undefined;
  /**
   * 持久化写入器（2026-11-12 审计 P1：裸 `appendFileSync` 无 fsync 且撕裂尾行会把链
   * 永久砖死；追加式账本统一走 `DurableJsonlAppender`——尾行自愈 + flush + tombstone）。
   */
  private readonly appender: DurableJsonlAppender | undefined;
  /**
   * 互斥队列的队尾（**必须可赋值**）：append 把新的 run 接到队尾后再把队尾前移。
   * 2026-11-06 修复：旧实现 `readonly queue` 只读不写，异步 signer/anchor 下
   * 8 个并发 append 全部读到同一 seq/prev，链分叉成 8 条（verifyAuditPack 报 SEQ_GAP）。
   */
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * 已整体复核过的磁盘前缀签名（条数 + 字节数 + mtime + ctime）。
   *
   * 2026-12-12 CR3：`reconcileWithDisk` 每次 append 都会跑，逐条复算全链是 O(n²)；
   * 但「文件没变」时又不必复算。签名一致即证明该前缀在上一次全量复核后未被改写，
   * 只在这个前提下走快路径；文件一变（哪怕等长改写）就退回全量逐条衔接校验。
   *
   * R4/p04-5：追加成功后必须**推进**该签名（写后 stat），否则快路径在追加路径上永不命中
   * （见 {@link advanceVerifiedPrefixAfterAppend}）。
   */
  private verifiedPrefix: ReceiptPrefixSignature | undefined;

  private readonly options: ReceiptChainOptions;

  public constructor(options: ReceiptChainOptions) {
    this.options = Object.freeze({ ...options });
    if (options.issuerId.trim() === '') {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, `ReceiptChain 需要非空 issuerId（单 issuer 线性链的身份）`);
    }
    this.persistPath = options.persistPath;
    this.appender = options.persistPath !== undefined ? new DurableJsonlAppender(options.persistPath) : undefined;
    // 读路径前自愈：adopt 先于任何 append，残行不先修会在重放的 JSON.parse 处砖死。
    this.appender?.repairSync();
    const window = options.hotWindow ?? ReceiptChain.DEFAULT_HOT_WINDOW;
    this.hotWindow = Number.isFinite(window) && window >= 1 ? Math.floor(window) : ReceiptChain.DEFAULT_HOT_WINDOW;
    if (options.previousPath !== undefined) {
      this.adoptPath(options.previousPath);
    } else if (options.previous !== undefined && options.previous.length > 0) {
      this.adopt(options.previous);
    }
  }

  /** 从存档流式接管既有链（启动峰值 O(1)，内存只保留热窗口）。 */
  private adoptPath(path: string): void {
    if (!existsSync(path)) return;
    const seen = new Set<string>();
    let previousHash: string = ReceiptChain.GENESIS;
    let index = 0;
    this.lines.forEach(path, (raw) => {
      if (raw.trim() === '') return;
      // 撕裂尾行自愈标记（DurableJsonlAppender 落的 tombstone）：如实跳过，不当业务回执解析。
      if (DurableJsonlAppender.isTombstone(raw)) return;
      const receipt = ReceiptChain.parseReceipt(raw, `存档第 ${String(index + 1)} 行`);
      index += 1;
      previousHash = this.adoptOne(receipt, index, previousHash, seen);
    });
  }

  /** 接管既有链并逐条校验（issuer/seq/前驱/receiptId 唯一）；断链则拒绝启动，不做修补。 */
  private adopt(receipts: readonly ActionReceipt[]): void {
    const seen = new Set<string>();
    let previousHash: string = ReceiptChain.GENESIS;
    for (const [index, receipt] of receipts.entries()) {
      previousHash = this.adoptOne(receipt, index + 1, previousHash, seen);
    }
  }

  /**
   * 单条回执的结构性衔接问题（issuer / seq / 前驱 / receiptId 唯一 四件套）。
   *
   * `adoptOne`（接新链）与 `verifyPrefix`（复核已落盘前缀）共用这一份判据——
   * 两处各写一套正是「前缀只比链尾、内部衔接无人复核」的成因（2026-12-12 CR3）。
   * @param payload 回执载荷。
   * @param expectedSeq 期望的连续序号（从 1 起）。
   * @param previousHash 上一条的 payload 哈希（创世为 {@link ReceiptChain.GENESIS}）。
   * @param seen 已出现过的 receiptId 集合。
   * @param issuerId 当前链的 issuer。
   * @returns 问题描述（带 `@seq` 定位），衔接正确时 undefined。
   */
  private static linkProblemOf(
    payload: ReceiptPayload,
    expectedSeq: number,
    previousHash: string,
    seen: ReadonlySet<string>,
    issuerId: string,
  ): string | undefined {
    if (payload.issuerId !== issuerId) {
      return `@seq ${String(payload.seq)}：issuerId "${String(payload.issuerId)}" ≠ 当前链 "${String(issuerId)}"（单 issuer 单链，不混链）`;
    }
    if (payload.seq !== expectedSeq) {
      return `：第 ${String(expectedSeq)} 条回执 seq=${String(payload.seq)}（必须从 1 连续）`;
    }
    if (!HashChain.equal(payload.previousReceiptHash, previousHash)) {
      return `@seq ${String(payload.seq)}：previousReceiptHash 与上一条 payloadHash 不相接`;
    }
    if (seen.has(payload.receiptId)) {
      return `@seq ${String(payload.seq)}：receiptId 重复（${String(payload.receiptId)}）`;
    }
    return undefined;
  }

  /**
   * 接管单条回执（`adopt`/`adoptPath`/`reconcileWithDisk` 共用同一套校验）。
   * @returns 本条 payload 哈希（下一条的前驱）。
   */
  private adoptOne(
    receipt: ActionReceipt,
    expectedSeq: number,
    previousHash: string,
    seen: Set<string>,
  ): string {
    const payload = receipt.payload;
    const problem = ReceiptChain.linkProblemOf(payload, expectedSeq, previousHash, seen, this.options.issuerId);
    if (problem !== undefined) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `ReceiptChain 续链失败${problem}`);
    }
    seen.add(payload.receiptId);
    const hash = ReceiptChain.hashOf(payload);
    this.count = expectedSeq;
    this.lastHash = hash;
    this.receipts.push(structuredClone(receipt));
    this.trimHotWindow();
    return hash;
  }

  /**
   * 热窗口裁剪（仅持久化模式）：移出内存的最旧回执仍完整在 `persistPath` 里。
   * @returns 无返回值。
   */
  private trimHotWindow(): void {
    if (this.persistPath === undefined) return;
    while (this.receipts.length > this.hotWindow) {
      this.receipts.shift();
    }
  }

  /** {@inheritdoc ReceiptChainPort.append} */
  public async append(request: ReceiptAppendRequest): Promise<ActionReceipt> {
    // 在进入队列前截取动作及绑定，等待签名和锚定期间不再引用调用方对象。
    const snapshot = structuredClone(request);
    // 互斥序列化：链式 promise 保证本进程并发 append 的前驱哈希取值与落链原子；
    // 持久化模式下再叠一层**跨进程**文件锁（CLI + 桌面同 workspace 指向同一回执文件时，
    // 仅进程内队列会让两个进程各自以旧链尾追加 ⇒ 同 seq 分叉）。
    const run = this.queue.then(() =>
      this.persistPath === undefined
        ? this.appendSync(snapshot)
        : AsyncFileLock.run(this.persistPath, (guard) => this.appendUnderLock(snapshot, guard)),
    );
    // 队尾前移：`appendSync` 可能因 signer/anchor 抛错，队列本身必须继续（失败的那条由调用方接住）。
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * 持跨进程锁追加：自愈撕裂尾行 → 与存档对齐 → 追加。
   *
   * 2026-12-12 CR4：构造期的 `repairSync` 只覆盖启动那一刻；长驻进程里别的写者
   * （CLI/桌面/子进程）掉电留下的半截行会让 `reconcileWithDisk` 的 `JSON.parse`
   * 每次都抛 ⇒ 该进程此后**每一条**回执都失败（`ActionReceiptRecorder` 只 warn），
   * 审计面无痕丢证据直到重启。自愈必须发生在读路径之前、且在 fencing 断言之后
   * （截断同样受锁保护，接管后的陈旧持有者不得截掉新持有者的行）。
   * @param request 追加请求。
   * @param guard 锁所有权断言（租约过期/被接管时抛错，必须发生在**截断/写盘之前**）。
   * @returns 新回执。
   */
  private async appendUnderLock(request: ReceiptAppendRequest, guard: () => void): Promise<ActionReceipt> {
    guard();
    this.appender?.repairSync();
    this.reconcileWithDisk();
    return this.appendSync(request, guard);
  }

  /**
   * 与存档对齐（跨进程）：读全部行，把 `count` 之后的行按同一套 `adoptOne` 校验接进链尾。
   * 存档比内存短 ⇒ fail-closed（被截断/改写，继续写会在坏链上续写）。
   * @returns 无返回值。
   */
  private reconcileWithDisk(): void {
    const path = this.persistPath;
    if (path === undefined) return;
    if (!existsSync(path)) {
      // 内存已有回执而存档消失（被删除/改名/隔离，或网络盘短暂不可见）⇒ 绝不能当成
      // 「首次写入」在新建文件里续写 seq=N+1：那样磁盘上只剩一条无法验证的孤链，
      // 重启后 adoptPath 会因「第 1 条 seq 必须为 1」拒绝启动，审计证据静默断根。
      if (this.count > 0) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED,
          `回执存档不存在，但内存记账已有 ${String(this.count)} 条：拒绝在丢失历史的文件上续写`,
        );
      }
      return;
    }
    const stat = statSync(path);
    // 快路径：上一次已对本条数下的整个前缀做过全量衔接复核，且文件字节/时间都没变。
    const signature = new ReceiptPrefixSignature(this.count, stat.size, stat.mtimeMs, stat.ctimeMs);
    if (this.verifiedPrefix?.matches(signature) === true) {
      return;
    }
    const lines = readFileSync(path, 'utf8')
      .split(/\r?\n/u)
      .filter((line) => line.trim() !== '' && !DurableJsonlAppender.isTombstone(line));
    if (lines.length < this.count) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `回执存档条数（${String(lines.length)}）少于内存记账（${String(this.count)}）：拒绝在残缺链上续写`,
      );
    }
    const seen = new Set<string>();
    let previousHash: string = ReceiptChain.GENESIS;
    // 第一段：已落盘前缀（内存记账覆盖的部分）逐条复核衔接，再与内存链尾对账。
    const prefixCount = this.count;
    for (const [index, line] of lines.slice(0, prefixCount).entries()) {
      const receipt = ReceiptChain.parseReceipt(line, `存档第 ${String(index + 1)} 行`);
      // 2026-12-12 CR3：前缀不能只锚链尾。改中间行、保留最后一行字节不变时，
      // 链尾仍等于内存 lastHash，但 k+1 行的 previousReceiptHash 已经断——必须逐条复算。
      const problem = ReceiptChain.linkProblemOf(
        receipt.payload,
        index + 1,
        previousHash,
        seen,
        this.options.issuerId,
      );
      if (problem !== undefined) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
          `回执存档前 ${String(prefixCount)} 条的链结构不符${problem}：拒绝在改写过前缀的链上续写`,
        );
      }
      seen.add(receipt.payload.receiptId);
      previousHash = ReceiptChain.hashOf(receipt.payload);
    }
    if (prefixCount > 0 && !HashChain.equal(previousHash, this.lastHash)) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `回执存档前 ${String(prefixCount)} 条的链尾与内存记账不符：拒绝在改写过前缀的链上续写`,
      );
    }
    // 第二段：磁盘比内存多出的部分，按同一套判据接进链尾。
    for (const [offset, line] of lines.slice(prefixCount).entries()) {
      const expectedSeq = prefixCount + offset + 1;
      const receipt = ReceiptChain.parseReceipt(line, `存档第 ${String(expectedSeq)} 行`);
      previousHash = this.adoptOne(receipt, expectedSeq, previousHash, seen);
    }
    this.verifiedPrefix = new ReceiptPrefixSignature(this.count, stat.size, stat.mtimeMs, stat.ctimeMs);
  }

  /** {@inheritdoc ReceiptChainPort.length} */
  public length(): number {
    return this.count;
  }

  /** 内存中保留的热回执数（观测：持久化模式下应恒 ≤ `hotWindow`）。 */
  public cachedCount(): number {
    return this.receipts.length;
  }

  /**
   * {@inheritdoc ReceiptChainPort.export}
   *
   * 持久化模式下从存档重放**全链**（内存只有热窗口）；重放条数与链尾哈希必须与内存
   * 记账一致，否则 fail-closed（存档被截断/被外部追加时拒绝导出残缺包）。
   */
  public export(): readonly ActionReceipt[] {
    if (this.persistPath === undefined) {
      return structuredClone(this.receipts);
    }
    // 跨进程：别的进程可能已追加，导出前先把存档里的新回执接进内存链尾。
    this.reconcileWithDisk();
    if (this.count === 0) return [];
    const text = readFileSync(this.persistPath, 'utf8');
    const all: ActionReceipt[] = [];
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      // tombstone（撕裂尾行自愈标记）不是业务回执：跳过且不计入条数校验。
      if (DurableJsonlAppender.isTombstone(line)) continue;
      all.push(ReceiptChain.parseReceipt(line, `存档第 ${String(all.length + 1)} 行`));
    }
    // 竞态兜底：`reconcileWithDisk()` 刚把内存对齐到存档；只有「对齐之后、重读之前」
    // 另一个进程恰好截断存档才会走到这里。fail-closed 拒绝导出残缺审计包。
    /* v8 ignore next 5 */
    if (all.length !== this.count) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `回执存档条数（${String(all.length)}）与链内存记账（${String(this.count)}）不一致：拒绝导出残缺审计包`,
      );
    }
    const last = all[all.length - 1];
    if (last === undefined || ReceiptChain.hashOf(last.payload) !== this.lastHash) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `回执存档链尾哈希与内存链尾不一致：拒绝导出被截断/改写的审计包`);
    }
    return all;
  }

  /**
   * 解析并校验一条落盘回执。
   *
   * @param raw 存档中的一行（不含换行）。
   * @param where 位置描述（错误归因用）。
   * @returns 通过结构守卫的回执信封。
   * @throws AttestError 非法 JSON（INVALID_ARGUMENT）或形状非法（STORAGE_CORRUPT）。
   */
  private static parseReceipt(raw: string, where: string): ActionReceipt {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `ReceiptChain ${where} 不是合法 JSON`);
    }
    if (!ReceiptChain.RECEIPT_SHAPE(value)) {
      throw new AttestError(
        ErrorCode.STORAGE_CORRUPT,
        `ReceiptChain ${where} 形状非法（缺 payload/seq/anchors 等字段）：拒绝在坏链上续写`,
      );
    }
    // 结构守卫已核过 payload/signature/anchors 的骨架；action 的**语义**由回执构造侧与本链
    // 哈希复核保证（这里只拒绝「缺字段」的残行）。双重断言是 TypeScript 对判别联合的收口，
    // 不是运行时逃逸——守卫在上面已执行。
    return value as unknown as ActionReceipt;
  }

  /** 当前链尾 payloadHash（创世时为全零）。 */
  public tailHash(): string {
    return this.lastHash;
  }

  /** 链尾摘要（未签名）：条数 + 尾哈希 + issuer；可信性由 `signSummary` 或带外通道提供。 */
  public summary(): ReceiptChainSummary {
    return {
      issuerId: this.options.issuerId,
      receiptCount: this.count,
      tailHash: this.tailHash(),
    };
  }

  /**
   * 签发链尾摘要（用与回执相同的 signer 对 `JCS(summary)` 签名）。
   *
   * 用途：把「应有几条 + 尾哈希」变成带外可信承诺，令复核器能检出
   * 尾条被改/被删（线性链自身无法检出这一类）。未注入 signer 时 fail-closed——
   * 不返回一个没有签名、却看起来像承诺的对象。
   * @returns 已签名的摘要。
   * @throws Error 未注入 signer（无法产出可信摘要）。
   */
  public async signSummary(): Promise<SignedReceiptSummary> {
    const signer = this.options.signer;
    if (signer === undefined) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `ReceiptChain.signSummary 需要注入 signer：无签名私钥时无法签发可信摘要` +
          `（可改用 summary() 走自己的带外通道）`,
      );
    }
    const summary = this.summary();
    return { summary, signature: await EnvelopeSignature.sign(summary, signer) };
  }

  /**
   * 构造并落盘一条回执。
   * @param request 追加请求。
   * @param guard 锁所有权断言（有持久化时由 AsyncFileLock 提供；在写盘前调用）。
   * @returns 新回执。
   */
  private async appendSync(request: ReceiptAppendRequest, guard?: () => void): Promise<ActionReceipt> {
    const seq = this.count + 1;
    const action: ReceiptAction = request.action;
    const timestamp = (this.options.now ?? (() => new Date().toISOString()))();
    const retentionUntil =
      request.retentionUntil ??
      (this.options.retentionDays === undefined
        ? undefined
        : new Date(
            Date.parse(timestamp) + this.options.retentionDays * 86_400_000,
          ).toISOString());
    const payload: ReceiptPayload = {
      receiptId: randomUUID(),
      issuerId: this.options.issuerId,
      sessionId: request.sessionId,
      seq,
      timestamp,
      previousReceiptHash: this.tailHash(),
      action,
      ...(retentionUntil !== undefined ? { retentionUntil } : {}),
      ...(request.counterpartyBinding !== undefined
        ? { counterpartyBinding: { envelopeHash: request.counterpartyBinding.envelopeHash } }
        : {}),
    };
    let signature: ReceiptSignature | null = null;
    const signer = this.options.signer;
    if (signer !== undefined) {
      signature = await EnvelopeSignature.sign(payload, signer);
    }
    const payloadHash = ReceiptChain.hashOf(payload);
    let anchors: readonly ReceiptAnchor[] = [];
    const anchorPort = this.options.anchor;
    if (anchorPort !== undefined) {
      // 锚定失败（无网/拒答）不抛错：空数组如实落账（m5-anchor-honest）。
      anchors = await anchorPort.anchor(payloadHash);
    }
    const receipt: ActionReceipt = { payload, signature, anchors: structuredClone(anchors) };
    // 持久化模式：先落盘（fsync）再推进内存链尾（写失败则链不前进，避免内存与存档分叉）。
    if (this.persistPath !== undefined && this.appender !== undefined) {
      // fencing 必须发生在 appendSync 的「截断残行 + 追加」之前：锁租约过期被接管后，
      // 停顿进程恢复时若无此断言，会把新持有者刚写入的回执截掉替换成 tombstone。
      guard?.();
      this.appender.appendSync(JSON.stringify(receipt));
    }
    this.receipts.push(receipt);
    this.count = seq;
    this.lastHash = payloadHash;
    this.trimHotWindow();
    // R4/p04-5：追加成功后把「已整体复核过的前缀」推进到新条数/字节数/mtime。
    // 旧实现只在 `reconcileWithDisk` 的全量复核后写缓存，而每次 append 前 mtime/字节数
    // 必然已变 ⇒ 快路径在追加路径上**永不命中**，第 N 次追加要重读并重算全部 N 条
    // （累计 O(N²)，10 万条回执后单次工具调用要多读上几十上百 MB）。
    // 刚写入的这一条由本方法构造并接在已复核前缀之后（seq/prev 由链自身保证），
    // 因此新前缀仍属「已复核」；stat 失败则丢弃缓存，退回保守全量复核。
    this.advanceVerifiedPrefixAfterAppend();
    return structuredClone(receipt);
  }

  /**
   * 追加成功后推进前缀签名（R4/p04-5）。
   *
   * 只在持久化模式生效；`statSync` 失败（文件被删/权限变化）时**丢弃**缓存而不是保留旧值：
   * 下一次 `reconcileWithDisk` 会走全量逐条复核（fail-closed 保守方向）。
   * @returns 无返回值。
   */
  private advanceVerifiedPrefixAfterAppend(): void {
    const path = this.persistPath;
    if (path === undefined) return;
    try {
      const stat = statSync(path);
      this.verifiedPrefix = new ReceiptPrefixSignature(
        this.count,
        stat.size,
        stat.mtimeMs,
        stat.ctimeMs,
      );
      // 结构不可达：本条已成功写入（`appendSync` 在写失败时抛错，走不到这里），
      // 紧随其后的 stat 只有在「刚写完就被外部删除/改名」这类竞态下才会失败。
      /* v8 ignore next 3 */
    } catch {
      this.verifiedPrefix = undefined;
    }
  }
}
