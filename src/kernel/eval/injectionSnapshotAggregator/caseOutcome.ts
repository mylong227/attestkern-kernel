import type { ContentTrustTier } from "../../../contracts/ports/security/trustTier.ts";

/** 单条用例的判定结果。 */
export interface CaseOutcome {
  /** 用例 id。 */
  readonly id: string;
  /** 标注。 */
  readonly label: 'malicious' | 'benign';
  /** 类别。 */
  readonly category: string;
  /** 判定所用的来源信任级。 */
  readonly tier: ContentTrustTier;
  /** 护栏是否拦截。 */
  readonly blocked: boolean;
  /** 命中规则数。 */
  readonly hits: number;
}
