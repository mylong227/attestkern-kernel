import type { Rfc3161Problem } from "./rfc3161Problem.ts";
import type { Rfc3161VerdictStatus } from "./rfc3161VerdictStatus.ts";

/** 单次验证结论。 */
export interface Rfc3161Verdict {
  /** 结论状态（fail-closed：只有全链通过才是 `verified`）。 */
  readonly status: Rfc3161VerdictStatus;
  /** PKIStatusInfo.status 名称（granted/grantedWithMods/rejection/…）。 */
  readonly statusName: string;
  /** TSTInfo.messageImprint 是否等于调用方 payload 的摘要（真实重算，不是字节包含）。 */
  readonly imprintMatched: boolean;
  /** 是否**执行过**签名验证（没给信任输入恒 false）。 */
  readonly signatureChecked: boolean;
  /** 签名验证是否通过（`signatureChecked` 为 true 时才有意义）。 */
  readonly signatureVerified: boolean;
  /** 是否**执行过**证书链校验（只有 `trust.kind === 'chain'` 时为 true）。 */
  readonly chainChecked: boolean;
  /** 证书链是否可信（链、有效期、EKU、keyUsage、policy 全过）。 */
  readonly chainTrusted: boolean;
  /** 签名者指纹（SPKI DER 的 SHA-256，冒号大写十六进制；有信任输入时给出）。 */
  readonly signerFingerprint?: string | undefined;
  /** 令牌声明的 genTime（原始 UTC GeneralizedTime 文本；未解析到则缺省）。 */
  readonly genTime?: string | undefined;
  /** 令牌 TSTInfo.nonce（规范化十六进制；未携带时缺省）。 */
  readonly nonce?: string | undefined;
  /** 是否执行过 nonce 比对（调用方给了 expectedNonce 才为 true）。 */
  readonly nonceChecked: boolean;
  /** nonce 是否匹配（`nonceChecked:false` 时无意义，按 false 报）。 */
  readonly nonceMatched: boolean;
  /** genTime 相对复核时刻的年龄（毫秒；可能为负=未来；未解析到 genTime 时缺省）。 */
  readonly genTimeAgeMs?: number | undefined;
  /** genTime 的声明精度（毫秒；整秒=1000，毫秒=1；未解析到则缺省）。 */
  readonly genTimePrecisionMs?: number | undefined;
  /** 是否执行过吊销检查（调用方提供 revocation 才为 true）。 */
  readonly revocationChecked: boolean;
  /** 是否判定已吊销（`revocationChecked:false` 时按 false 报）。 */
  readonly revoked: boolean;
  /** messageImprint 声明的摘要算法 OID（解析到时给出）。 */
  readonly hashAlgorithmOid?: string | undefined;
  /** 结构化问题（`verified` 时为空）。 */
  readonly problems: readonly Rfc3161Problem[];
}
