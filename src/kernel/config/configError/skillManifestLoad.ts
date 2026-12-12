import type { SkillEntry } from '../../../contracts/ports/skill/skillEntry.ts';
import type { SkillSignatureState } from "./skillSignatureState.ts";

/**
 * 技能包加载结果（R4/p09-5）：归一化后的技能 + 验签状态。
 *
 * 调用方（`--skills` 加载点）必须把 `signature` 如实呈现/记录；`'unverified'` 表示
 * 来源未被证明（未签名或只有完整性），不得当成已验证。
 */
export interface SkillManifestLoad {
  readonly skills: readonly SkillEntry[];
  readonly signature: SkillSignatureState;
}
