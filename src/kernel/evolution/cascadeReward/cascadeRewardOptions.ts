import type { RewardVerdict } from "../rewardCoverageMeter.ts";
import type { CodeCandidate } from "../rlvrLoop.ts";
import type { StaticCheck } from "./staticCheck.ts";

/** 级联评估选项。 */
export interface CascadeRewardOptions {
  /** 内层判据（真实 `verifyCommand`；**只**在静态预检全部通过后才被调用）。 */
  readonly inner: (candidate: CodeCandidate) => Promise<RewardVerdict>;
  /** 静态预检项（缺省 = {@link CascadeReward.defaultChecks}）。 */
  readonly checks?: readonly StaticCheck[] | undefined;
}
