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
  /**
   * 候选试跑是否使用隔离拷贝（默认 false，保持既有真实试跑契约）。
   *
   * 生产组合根应传 true：候选写入临时工作区，真实文件在试验期间不被改动；
   * 依赖 git 元数据或必须观察真实路径副作用的测试应保持 false。
   */
  readonly staging?: boolean | undefined;
}
