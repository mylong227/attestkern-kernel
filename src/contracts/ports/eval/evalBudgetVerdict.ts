import type { EvalBudgetProfile } from './evalBudgetProfile.ts';
import type { EvalBudgetProblemCode } from './evalBudgetProblemCode.ts';

/** 多模型评测预算准入裁决：档位只降不升，绝不伪造发布准入。 */
export interface EvalBudgetVerdict {
  /** 请求档位（非法归一为 smoke）。 */
  readonly requested: EvalBudgetProfile;
  /** 准入后实际生效档位（条件不满足降为 smoke）。 */
  readonly granted: EvalBudgetProfile;
  /** 是否允许进入发布前多模型评测（仅 release 档全条件满足为真）。 */
  readonly releaseEligible: boolean;
  /** 去重后有效模型数。 */
  readonly modelCount: number;
  /** 归一后 k。 */
  readonly k: number;
  /** 逐条机读原因；为空表示全条件满足。 */
  readonly reasons: readonly EvalBudgetProblemCode[];
}
