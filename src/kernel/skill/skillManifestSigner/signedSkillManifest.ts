import type { SkillEntry } from "../../../contracts/ports/skill/skillEntry.ts";

/** 已签名技能包。 */
export interface SignedSkillManifest {
  /** 版本固定 1。 */
  readonly version: 1;
  /** 技能清单。 */
  readonly skills: readonly SkillEntry[];
  /** 分发方公钥（PEM）。 */
  readonly publicKey: string;
  /** Ed25519 签名（base64）。 */
  readonly signature: string;
}
