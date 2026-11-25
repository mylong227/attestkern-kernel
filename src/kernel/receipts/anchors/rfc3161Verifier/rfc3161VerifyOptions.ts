import { type Rfc3161RevocationEvidence } from "../rfc3161Revocation.ts";
import type { Rfc3161TrustInput } from "./rfc3161TrustInput.ts";

/** 验证选项。 */
export interface Rfc3161VerifyOptions {
  /** TSA 信任输入；缺省 ⇒ 结论只能是 `untrusted`（绝不 `verified`）。 */
  readonly trust?: Rfc3161TrustInput | undefined;
  /**
   * 调用方期望的 TSA nonce（十六进制或十进制字符串）。
   *
   * 给了就**必须**匹配：令牌缺 nonce 或值不等 ⇒ `ANCHOR_NONCE_MISMATCH` + `untrusted`。
   * 未给时不检查（旧令牌兼容）。
   */
  readonly expectedNonce?: string | undefined;
  /** 复核基准时刻（缺省 `new Date()`）；用于 genTime 未来/年龄窗口。 */
  readonly now?: Date | undefined;
  /** 允许的最大令牌年龄（毫秒）；超过 ⇒ `ANCHOR_TIME_INVALID`。缺省不检查。 */
  readonly maxAgeMs?: number | undefined;
  /** 允许的未来时钟偏移（毫秒，缺省 5 分钟）；genTime 超过 `now + skew` ⇒ `ANCHOR_TIME_INVALID`。 */
  readonly maxFutureSkewMs?: number | undefined;
  /** 可选离线吊销证据（CRL/OCSP）；给出即必须验证，不能证明未吊销 ⇒ `untrusted`。 */
  readonly revocation?: Rfc3161RevocationEvidence | undefined;
  /** 吊销证据的签发者证书 PEM（`trust.kind:'certificate'` 时用于验 CRL/OCSP 签名）。 */
  readonly revocationIssuerPem?: string | undefined;
}
