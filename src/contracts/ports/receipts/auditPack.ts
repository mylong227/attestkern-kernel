/**
 * 审计包契约（M5 立信）：签发方导出、第三方离线复核的**唯一交换格式**。
 *
 * 复核纪律（m5-anchor-honest / m5-offline-verify）：
 *  - 复核**零出网**：验签用包内/调用方提供的信任根，锚定只做形态与内嵌哈希校验；
 *  - 查无依据 → `unproven` + 原因码，不静默丢弃；
 *  - 无信任根 → `signatureChecked:false`，绝不把「没查」说成「查过」。
 */
import type { ActionReceipt } from './actionReceipt.ts';

/** 审计包：一个 issuer 的一段线性链。 */
export interface AuditPack {
  readonly issuerId: string;
  readonly exportedAt: string;
  /** 链序回执（不得乱序/缺号——复核器会核对 seq 连续与前驱哈希）。 */
  readonly receipts: readonly ActionReceipt[];
}

/** 复核问题码（机读）。 */
export type ReceiptProblemCode =
  | 'CHAIN_BREAK'
  | 'SEQ_GAP'
  | 'PAYLOAD_HASH_MISMATCH'
  | 'NOT_CANONICAL'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN'
  | 'NOT_ANCHORED'
  | 'ANCHOR_MISMATCH'
  /**
   * 锚令牌内嵌了本回执载荷哈希，但复核器**没有** RFC 3161 CMS 验签能力 ⇒ 锚定未证明。
   *
   * 2026-11-08 审计 P2：旧实现把「token 字节里包含 digest」当成 `anchored:true`，于是
   * `token = base64(digest)` 这种伪造令牌即可判合规；现在把「包含」与「已验证」分开。
   */
  | 'ANCHOR_UNVERIFIED'
  /** 空包（receipts 为空数组）：空真值不得判 ok（vacuous every），机读为 EMPTY_PACK。 */
  | 'EMPTY_PACK'
  /** 包/回执形状非法（null、receipts 非数组、缺 payload/anchors 等）——fail-closed 拒绝，不抛裸异常。 */
  | 'MALFORMED_PACK'
  /** 与调用方提供的可信摘要（条数/尾哈希）不符——检出尾截断/尾篡改。 */
  | 'EXPECTED_MISMATCH';

/** 单条复核问题。 */
export interface ReceiptProblem {
  readonly code: ReceiptProblemCode;
  readonly seq: number;
  readonly detail: string;
}

/** 单条回执的复核结论。 */
export interface ReceiptVerdict {
  readonly seq: number;
  readonly receiptId: string;
  /** 载荷哈希重算是否一致、链是否连续。 */
  readonly chainOk: boolean;
  /**
   * 签名是否**被检查过**：有信任根且验签执行过才为 true；
   * 无信任根（`signature:null` 或未提供 trustStore）恒为 false——如实。
   */
  readonly signatureChecked: boolean;
  /** 验签结果（signatureChecked=true 时有意义）。 */
  readonly signatureValid: boolean | null;
  /**
   * 是否**已验证**外部锚定（合规档必填）。
   *
   * 2026-11-08 审计 P2：没有 RFC 3161 CMS 验签器时恒为 false——「令牌内嵌了载荷哈希」
   * 只是形态匹配，不等于 TSA 签名被验证过（见 {@link anchorTokenContainsDigest}）。
   */
  readonly anchored: boolean;
  /**
   * 锚令牌字节是否内嵌本回执的载荷哈希（**形态匹配，不是验签**）。
   *
   * 2026-11-08 审计 P2：这是判定 `anchored` 的旧依据被单独暴露成诚实命名的布尔；
   * 伪造令牌 `base64(digest)` 会令它为 true，但绝不能再被读成「已锚定」。
   */
  readonly anchorTokenContainsDigest: boolean;
  /** 查无依据/未实现项如实声明。 */
  readonly unproven: readonly string[];
}

/** 整包复核结论。 */
export interface AuditPackVerdict {
  /** 结构/链/验签是否全部通过。空包恒 false（`EMPTY_PACK`）。 */
  readonly ok: boolean;
  readonly receiptCount: number;
  /**
   * 包级合规（全部 chainOk 且全部 `anchored` 且签名全部被检查且有效）。
   *
   * 2026-11-08 审计 P2：`anchored` 只认「锚定签名被验证过」；本仓尚无 CMS 验签器 ⇒
   * `compliant` 实际恒 false，绝不再让「令牌包含哈希」冒充外部锚定。
   */
  readonly compliant: boolean;
  readonly signatureChecked: boolean;
  readonly problems: readonly ReceiptProblem[];
  readonly verdicts: readonly ReceiptVerdict[];
}

/**
 * 可信摘要（可选）：调用方从**带外可信通道**拿到的包级承诺。
 *
 * 为什么需要：线性哈希链只能检出「中间」篡改——每条回执由**下一条**的
 * `previousReceiptHash` 绑定；尾条被改或尾条被删，链本身仍然自洽（2026-11-06 压测复现：
 * 3 条包改尾条 / 删尾条均 `ok:true`）。要检出尾截断，必须把「应有几条 + 尾哈希」
 * 从链外钉住（例如随审计包一起签发的清单、锚定令牌或发布公告）。
 */
export interface AuditPackExpectation {
  /** 期望的 issuer（可选；给出时与包内 issuerId 比对）。 */
  readonly issuerId?: string | undefined;
  /** 期望的回执条数（含创世）。 */
  readonly receiptCount: number;
  /** 期望的尾条 payloadHash（空包为 64 个 '0'）。 */
  readonly tailHash: string;
}
