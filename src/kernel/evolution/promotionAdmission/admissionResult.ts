import type { Candidate, PromotionVerdict } from "../../../contracts/ports/runtime/evolution.ts";
import type { ImprovementProposal } from "../failurePatternMiner.ts";
import type { AdmissionRejection } from "./admissionRejection.ts";

/** 准入结果。 */
export interface AdmissionResult {
  /** 重写后的裁决流（准入剔除项被改写为 promoted=false 并附理由；其余原样）。 */
  readonly verdicts: readonly PromotionVerdict[];
  /** 最终准入的候选（顺序与裁决流一致）。 */
  readonly promoted: readonly Candidate[];
  /** 被准入层剔除的候选明细。 */
  readonly rejections: readonly AdmissionRejection[];
  /** 多样性塌缩告警（去重率低于守卫阈值 ⇒ Echo Trap 风险）。 */
  readonly collapsed: boolean;
  /** 准入后种群去重率（distinct / admitted）。 */
  readonly distinctRatio: number;
  /** 失败模式挖掘产出的改进提案（对累积失败历史聚类，频次降序）。 */
  readonly proposals: readonly ImprovementProposal[];
}
