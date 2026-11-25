import { AnnealedAcceptance } from "../annealedAcceptance.ts";
import { DiversityGuard } from "../diversityGuard.ts";
import { FailurePatternMiner } from "../failurePatternMiner.ts";

/** 准入器选项（全部有保守默认）。 */
export interface PromotionAdmissionOptions {
  /** 退火接受器（默认 `new AnnealedAcceptance()`：种子 20260913、T0=1.0、cooling=0.95）。 */
  readonly acceptance?: AnnealedAcceptance | undefined;
  /** 多样性守卫（默认 `new DiversityGuard()`：同指纹配额 2）。 */
  readonly guard?: DiversityGuard | undefined;
  /** 失败模式挖掘器（默认 `new FailurePatternMiner()`：频次阈值 3）。 */
  readonly miner?: FailurePatternMiner | undefined;
}
