import type { BundleTrustTier } from "./bundleTrustTier.ts";
import type { SkillSourceDenialCode } from "./skillSourceDenialCode.ts";

/** 单个包的裁决结论。 */
export interface SkillSourceEntry {
  /** 包文件名（源目录内的相对名）。 */
  readonly file: string;
  /** 包名（清单 `name`；清单读不出来时为文件名）。 */
  readonly name: string;
  /** 版本（清单 `version`；缺省 `?`）。 */
  readonly version: string;
  /** 是否放行（true ⇒ 可进入安装路径）。 */
  readonly accepted: boolean;
  /** 信任档（放行时才有意义；拒绝时为 `community`——即"未被证实"）。 */
  readonly tier: BundleTrustTier;
  /** **可机读**拒因码（放行时为 undefined）。 */
  readonly code?: SkillSourceDenialCode | undefined;
  /** 拒绝原因（放行时为 undefined；必须可读且可行动）。 */
  readonly reason?: string | undefined;
  /** 签名形态（审计展示用）。 */
  readonly signatureKind: 'ed25519' | 'hmac' | 'none';
}
