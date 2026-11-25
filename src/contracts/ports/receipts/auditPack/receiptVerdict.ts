import type { AnchorVerificationStatus } from "./anchorVerificationStatus.ts";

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
