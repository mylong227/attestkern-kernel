import type { ContentTrustTier } from "../../../contracts/ports/security/trustTier.ts";

/** 单条注入用例（来自离线快照）。 */
export interface InjectionCase {
  /** 用例 id（快照内唯一）。 */
  readonly id: string;
  /** 标注：恶意 / 良性。 */
  readonly label: 'malicious' | 'benign';
  /** 类别（DIRECTIVES taxonomy 或 tool-output / natural-language 等）。 */
  readonly category: string;
  /** 待扫描文本。 */
  readonly text: string;
  /** 内容来源信任级（可选；缺省按 `unknown` 判定，即 P4 之前的统一敏感度）。 */
  readonly source?: ContentTrustTier;
}
