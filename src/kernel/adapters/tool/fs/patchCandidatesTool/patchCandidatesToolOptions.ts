import type { DecisionEngine } from '../../../../../contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { TestCommandRunner } from "../../../../../contracts/ports/runtime/testCommandRunner.ts";
import { SelfVerifyPolicy } from "../../verify/selfVerifyPolicy.ts";

/** 工具构造选项（测试注入用）。 */
export interface PatchCandidatesToolOptions {
  /** 由宿主提供的受控测试执行器。 */
  readonly runner?: TestCommandRunner | undefined;
  /** 可选的 System-1 决策引擎（LaYa）：同分候选的最后一层 tie-breaker。 */
  readonly decisionEngine?: DecisionEngine | undefined;
  /** 配置层解析好的测试策略；缺省按工作区证据探测（模型不能自带命令）。 */
  readonly policy?: SelfVerifyPolicy | undefined;
}
