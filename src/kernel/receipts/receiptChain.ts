/**
 * 回执链实现（M5 立信核心）。
 *
 * 单 issuer 线性链：`payloadHash = SHA256(utf8(JCS(payload)))`，每条
 * `previousReceiptHash` = 追加时刻链尾的 payloadHash，创世 = 64 个 '0'。
 * 并发 append 由互斥队列序列化（`m5-chain-linear`：100 并发零分叉）。
 *
 * 诚实纪律：signer 未注入 ⇒ `signature: null`（不编造）；anchorPort 未注入
 * 或取锚失败 ⇒ `anchors: []`（如实），复核判 `anchored:false`。
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ActionReceipt, ReceiptAnchor, ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type {
  AnchorPort,
} from '../../contracts/ports/receipts/anchorPort.ts';
import type {
  ReceiptAppendRequest,
  ReceiptChainPort,
} from '../../contracts/ports/receipts/receiptChainPort.ts';
import type { ReceiptAction, ReceiptPayload } from '../../contracts/ports/receipts/receiptPayload.ts';
import type {
  ReceiptChainSummary,
  SignedReceiptSummary,
} from '../../contracts/ports/receipts/receiptSummary.ts';
import { Jcs } from './jcs.ts';
import { HashChain } from '../util/hashChain.ts';
import { DurableJsonlAppender } from '../util/durableJsonlAppender.ts';
import { EnvelopeSignature } from './envelopeSignature.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { JsonlLines } from '../util/jsonlLines.ts';
import { existsSync } from 'node:fs';

/** 回执签发方端口：覆盖 payload 字节，产出签名块（无信任根的部署不注入本端口）。 */
export interface ReceiptSigner {
  /** 密钥标识。 */
  readonly kid: string;
  /** 签名算法标识。 */
  readonly alg: 'EdDSA' | 'ES256';
  /** 对 payload 规范化字节签名。 */
  sign(payloadBytes: Uint8Array): Promise<Uint8Array>;
}

/** 回执链（实例 = 一条 issuer 线性链；静态 = 全链共享的哈希约定）。 */
export class ReceiptChain implements ReceiptChainPort {
  /** 全零创世哈希（对齐 draft-marques-asqav-compliance-receipts 的创世定义；与 HashChain 同源）。 */
  public static readonly GENESIS: string = HashChain.GENESIS;

  /** 计算回执载荷哈希（全链的链接字节；收证方用同一函数重算）。 */
  public static hashOf(payload: ReceiptPayload): string {
    return createHash('sha256').update(Buffer.from(Jcs.serialize(payload), 'utf8')).digest('hex');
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

  public constructor(private readonly options: ReceiptChainOptions) {
    if (options.issuerId.trim() === '') {
      throw new Error(KernelTexts.get('receiptChain.constructor.error.1'));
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

  /**
   * 从存档**流式**接管既有一条链（启动峰值 O(1)）：逐行解析并复用同一套逐条校验，
   * 内存只保留热窗口。
   * @param path 回执 JSONL 路径。
   * @returns 无返回值。
   * @throws Error 坏行、issuer/seq/前驱/重复 id 不满足时抛出。
   */
  private adoptPath(path: string): void {
    if (!existsSync(path)) return;
    const seen = new Set<string>();
    let previousHash: string = ReceiptChain.GENESIS;
    let index = 0;
    JsonlLines.forEach(path, (raw) => {
      if (raw.trim() === '') return;
      // 撕裂尾行自愈标记（DurableJsonlAppender 落的 tombstone）：如实跳过，不当业务回执解析。
      if (DurableJsonlAppender.isTombstone(raw)) return;
      let receipt: ActionReceipt;
      try {
        receipt = JSON.parse(raw) as ActionReceipt;
      } catch {
        throw new Error(KernelTexts.get('receiptChain.adopt.error.6', { arg0: String(index + 1) }));
      }
      index += 1;
      previousHash = this.adoptOne(receipt, index, previousHash, seen);
    });
  }

  /**
   * 接管既有链并逐条校验（同 issuer / seq 连续 / 前驱 hash 相接 / receiptId 唯一）。
   *
   * 为什么在校验上 fail-closed：续链接管意味着「承认这些历史是本 issuer 的过去」。
   * 若前驱断链或 seq 有洞，后续 append 会在一条已经不可复核的链上继续写，
   * 比拒绝启动更糟——审计链宁可不写，也不做「看起来连续」的修补。
   * @param receipts 既有回执（按链序）。
   * @returns 无返回值。
   * @throws Error issuer/seq/前驱/重复 id 任一不满足时抛出（带具体 seq）。
   */
  private adopt(receipts: readonly ActionReceipt[]): void {
    const seen = new Set<string>();
    let previousHash: string = ReceiptChain.GENESIS;
    for (const [index, receipt] of receipts.entries()) {
      previousHash = this.adoptOne(receipt, index + 1, previousHash, seen);
    }
  }

  /**
   * 接管单条回执（`adopt` 与流式 `adoptPath` 共用同一套校验，防止两份口径漂移）。
   * @param receipt 回执。
   * @param expectedSeq 期望序号（1-based）。
   * @param previousHash 前驱哈希。
   * @param seen 已见 receiptId 集合（跨条去重）。
   * @returns 本条 payload 哈希（下一条的前驱）。
   * @throws Error issuer/seq/前驱/重复 id 任一不满足时抛出。
   */
  private adoptOne(
    receipt: ActionReceipt,
    expectedSeq: number,
    previousHash: string,
    seen: Set<string>,
  ): string {
    const payload = receipt.payload;
    if (payload.issuerId !== this.options.issuerId) {
      throw new Error(
        KernelTexts.get('receiptChain.adopt.error.1', { arg0: String(payload.seq), arg1: String(payload.issuerId) }) +
          KernelTexts.get('receiptChain.adopt.error.2', { arg0: String(this.options.issuerId) }),
      );
    }
    if (payload.seq !== expectedSeq) {
      throw new Error(
        KernelTexts.get('receiptChain.adopt.error.3', { arg0: String(expectedSeq), arg1: String(payload.seq) }),
      );
    }
    if (payload.previousReceiptHash !== previousHash) {
      throw new Error(
        KernelTexts.get('receiptChain.adopt.error.4', { arg0: String(payload.seq) }),
      );
    }
    if (seen.has(payload.receiptId)) {
      throw new Error(
        KernelTexts.get('receiptChain.adopt.error.5', { arg0: String(payload.seq), arg1: String(payload.receiptId) }),
      );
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
  public append(request: ReceiptAppendRequest): Promise<ActionReceipt> {
    // 互斥序列化：链式 promise 保证并发 append 的前驱哈希取值与落链原子（m5-chain-linear）。
    const run = this.queue.then(() => this.appendSync(request));
    // 队尾前移：`appendSync` 可能因 signer/anchor 抛错，队列本身必须继续（失败的那条由调用方接住）。
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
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
      return [...this.receipts];
    }
    if (this.count === 0) return [];
    const text = readFileSync(this.persistPath, 'utf8');
    const all: ActionReceipt[] = [];
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue;
      // tombstone（撕裂尾行自愈标记）不是业务回执：跳过且不计入条数校验。
      if (DurableJsonlAppender.isTombstone(line)) continue;
      all.push(JSON.parse(line) as ActionReceipt);
    }
    if (all.length !== this.count) {
      throw new Error(
        KernelTexts.get('receiptChain.export.error.1', {
          arg0: String(all.length),
          arg1: String(this.count),
        }),
      );
    }
    const last = all[all.length - 1];
    if (last === undefined || ReceiptChain.hashOf(last.payload) !== this.lastHash) {
      throw new Error(KernelTexts.get('receiptChain.export.error.2'));
    }
    return all;
  }

  /** 当前链尾 payloadHash（创世时为全零）。 */
  public tailHash(): string {
    return this.lastHash;
  }

  /**
   * 链尾摘要（未签名）：条数 + 尾哈希 + issuer。
   *
   * 单独暴露未签名版，是因为「摘要」本身不是秘密；可信性由 {@link signSummary} 的签名
   * 或宿主自己的带外通道提供（例如随审计包发布公告）。
   * @returns 当前链尾摘要（确定性）。
   */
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
      throw new Error(
        KernelTexts.get('receiptChain.signSummary.error.1') +
          KernelTexts.get('receiptChain.signSummary.error.2'),
      );
    }
    const summary = this.summary();
    return { summary, signature: await EnvelopeSignature.sign(summary, signer) };
  }

  private async appendSync(request: ReceiptAppendRequest): Promise<ActionReceipt> {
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
    let anchors: readonly ReceiptAnchor[] = [];
    const anchorPort = this.options.anchor;
    if (anchorPort !== undefined) {
      // 锚定失败（无网/拒答）不抛错：空数组如实落账（m5-anchor-honest）。
      anchors = await anchorPort.anchor(ReceiptChain.hashOf(payload));
    }
    const receipt: ActionReceipt = { payload, signature, anchors };
    // 持久化模式：先落盘（fsync）再推进内存链尾（写失败则链不前进，避免内存与存档分叉）。
    if (this.persistPath !== undefined && this.appender !== undefined) {
      this.appender.appendSync(JSON.stringify(receipt));
    }
    this.receipts.push(receipt);
    this.count = seq;
    this.lastHash = ReceiptChain.hashOf(payload);
    this.trimHotWindow();
    return receipt;
  }
}

/** 回执链选项。 */
export interface ReceiptChainOptions {
  /** 链身份（issuerId；必须非空——单 issuer 线性链的身份）。 */
  readonly issuerId: string;
  /** 签名端口（可选；缺省回执如实未签名）。 */
  readonly signer?: ReceiptSigner | undefined;
  /** 锚定端口（可选；缺省回执如实无锚）。 */
  readonly anchor?: AnchorPort | undefined;
  /** 时钟（可注入，测试用）；缺省系统时钟。 */
  readonly now?: (() => string) | undefined;
  /** 缺省保留天数（写入 retentionUntil；缺省不承诺保留期）。 */
  readonly retentionDays?: number | undefined;
  /**
   * 接管既有回执（跨重启续链）：必须满足同 issuer、seq 从 1 连续、前驱哈希逐条相接。
   * 不满足即抛错（fail-closed）——审计链不接受「看起来能接上」的猜测。
   */
  readonly previous?: readonly ActionReceipt[] | undefined;
  /**
   * 既有链存档路径（可选；2026-11-10 启动峰值收尾）。
   *
   * 提供后从文件**逐行流式**接管，构造期内存峰值 O(1)（只保留热窗口）；
   * 与 `previous` 二选一（优先本项）。校验口径与 `adopt` 完全一致。
   */
  readonly previousPath?: string | undefined;
  /**
   * 全链存档路径（可选；2026-11-10 信息保全）。
   *
   * 提供后：`append` 先写该 JSONL 再推进内存；内存只保留最近 `hotWindow` 条；
   * `export()` 从存档重放全链（条数/链尾哈希必须与内存记账一致，否则 fail-closed）。
   * 不提供则退回旧的全量内存行为（第三方/测试形态）。
   */
  readonly persistPath?: string | undefined;
  /** 内存热回执数上限（缺省 {@link ReceiptChain.DEFAULT_HOT_WINDOW}）。 */
  readonly hotWindow?: number | undefined;
}
