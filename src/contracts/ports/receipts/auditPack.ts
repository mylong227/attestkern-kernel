/**
 * 审计包契约（M5 立信）：签发方导出、第三方离线复核的**唯一交换格式**。
 *
 * 复核纪律（m5-anchor-honest / m5-offline-verify）：
 *  - 复核**零出网**：验签用包内/调用方提供的信任根；RFC 3161 锚定由
 *    `Rfc3161Verifier` 解析 TimeStampResp/TSTInfo/CMS 并重算 imprint，调用方给 TSA
 *    信任输入时再验 CMS 签名（不给 ⇒ `ANCHOR_UNTRUSTED`，绝不判 `anchored`）；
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
   * 锚定存在但**未被验证**（历史上用于「令牌内嵌哈希但无 CMS 验签器」；现在仅保留给
   * 没有验签器的锚类型（如 `ots`），或旧版复核器产出的问题流）。
   *
   * 2026-11-08 审计 P2：旧实现把「token 字节里包含 digest」当成 `anchored:true`，于是
   * `token = base64(digest)` 这种伪造令牌即可判合规；现在把「解析出的 imprint 匹配」
   * 与「CMS 签名被验证」分开，后者才是 `anchored` 的唯一依据。
   */
  | 'ANCHOR_UNVERIFIED'
  /** 锚令牌不是可解析的 RFC 3161 TimeStampResp/CMS（伪造、截断、非 DER…）——fail-closed。 */
  | 'ANCHOR_MALFORMED'
  /** TSTInfo.messageImprint ≠ 本回执载荷摘要（换锚/错配/载荷被改）。 */
  | 'ANCHOR_IMPRINT_MISMATCH'
  /** CMS 签名在给定 TSA 信任输入下验证失败（eContent/signedAttrs 被改或密钥不符）。 */
  | 'ANCHOR_SIGNATURE_INVALID'
  /** 有合法令牌但**没有**提供 TSA 信任输入：签名未验证，锚定未证明（绝不判锚定）。 */
  | 'ANCHOR_UNTRUSTED'
  /** 令牌声明的摘要/签名算法不受支持（只支持 SHA-256/384/512 + RSA-PKCS#1/ECDSA）——不猜。 */
  | 'ANCHOR_UNSUPPORTED_HASH'
  /** 调用方给了期望 nonce，但令牌 TSTInfo.nonce 缺失或不等（重放/错配）。 */
  | 'ANCHOR_NONCE_MISMATCH'
  /** genTime 不满足调用方的时间窗口（未来过远 / 超过最大年龄）。 */
  | 'ANCHOR_TIME_INVALID'
  /** 调用方提供的 CRL/OCSP 证据判定叶子证书已吊销。 */
  | 'ANCHOR_REVOKED'
  /** 正面的可机读记录：该锚的 imprint 匹配**且** CMS 签名已验证（不压 `ok`/`compliant`）。 */
  | 'ANCHOR_VERIFIED'
  /** 空包（receipts 为空数组）：空真值不得判 ok（vacuous every），机读为 EMPTY_PACK。 */
  | 'EMPTY_PACK'
  /** 包/回执形状非法（null、receipts 非数组、缺 payload/anchors 等）——fail-closed 拒绝，不抛裸异常。 */
  | 'MALFORMED_PACK'
  /** 与调用方提供的可信摘要（条数/尾哈希）不符——检出尾截断/尾篡改。 */
  | 'EXPECTED_MISMATCH'
  /**
   * 回执载荷的 issuerId 与包级/调用方期望的 issuerId 不一致——重贴标签检出
   * （2026-11-11 审计 P2：结构层此前不核对 issuer 身份标签，重贴标签的包可判
   * 「结构完好」误导展示/归责层）。
   */
  | 'ISSUER_MISMATCH'
  /** 回执保留期已过（retentionUntil < 复核时刻）——保留承诺未兑现。 */
  | 'RETENTION_EXPIRED'
  /** counterparty_binding.envelope_hash 与调用方期望不符。 */
  | 'COUNTERPARTY_MISMATCH'
  /** 见证人（distinct TSA 签名者）数量未达到 quorum。 */
  | 'WITNESS_QUORUM_NOT_MET';

/** 单条复核问题。 */
export interface ReceiptProblem {
  readonly code: ReceiptProblemCode;
  readonly seq: number;
  readonly detail: string;
}

/**
 * 锚定验证状态（单条回执内所有 anchor 的聚合口径）。
 *
 * - `none`：没有锚（合规档必填，见 `NOT_ANCHORED`）；
 * - `verified`：**imprint 匹配且 CMS 签名在给定信任输入下验证通过**——`anchored` 的唯一来源；
 * - `unsupported` / `malformed` / `imprint-mismatch` / `signature-invalid` / `untrusted`：
 *   fail-closed 的未证明状态，各自对应一个 `ANCHOR_*` 问题码。
 */
export type AnchorVerificationStatus =
  | 'none'
  | 'verified'
  | 'unsupported'
  | 'malformed'
  | 'imprint-mismatch'
  | 'signature-invalid'
  | 'untrusted';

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
   * 2026-11-08 审计 P2 的后续：由 `Rfc3161Verifier` 真实解析并验签后才为 true；
   * 「令牌内嵌了载荷哈希」只是 imprint 形态匹配，不等于 TSA 签名被验证过
   * （见 {@link anchorTokenContainsDigest} 与 {@link anchorStatus}）。
   */
  readonly anchored: boolean;
  /** `anchored` 的显式别名：imprint 匹配 + CMS 签名在信任输入下验证通过才为 true。 */
  readonly anchorVerified: boolean;
  /**
   * 令牌 TSTInfo 的 messageImprint 是否等于本回执载荷摘要（**真实重算，不是字节包含**）。
   *
   * 畸形/伪造令牌没有可解析的 imprint ⇒ false——`token = base64(digest)` 不再能让它为真。
   */
  readonly anchorTokenContainsDigest: boolean;
  /** 锚定验证聚合状态（没有锚时为 `none`）。 */
  readonly anchorStatus: AnchorVerificationStatus;
  /** 令牌声明的 genTime（原始 UTC GeneralizedTime 文本；未解析到则缺省）。 */
  readonly anchorGenTime?: string | undefined;
  /** 签名者指纹（SPKI DER 的 SHA-256，冒号大写十六进制；有 TSA 信任输入时才给出）。 */
  readonly anchorSignerFingerprint?: string | undefined;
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
   * `anchored` 只认「imprint 匹配 + CMS 签名在调用方 TSA 信任输入下验证通过」；
   * 没有信任输入时锚定只能标 `ANCHOR_UNTRUSTED`，因此 `compliant` 为 false——
   * 「令牌包含哈希」或「令牌可解析」都不能冒充外部锚定。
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
