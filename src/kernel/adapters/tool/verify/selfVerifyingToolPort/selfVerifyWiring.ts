import type { DecisionEngine } from '../../../../../contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { VerificationBudget } from '../verificationBudget.ts';
import type { DecisionTracePort } from '../../../../../contracts/ports/decision/decisionTrace/decisionTracePort.ts';
import type { FailureReflectionPort } from '../../../../../contracts/ports/memory/failureReflection/failureReflectionPort.ts';
import type { ProcessRewardPort } from '../../../../../contracts/ports/memory/processReward/processRewardPort.ts';
import type { TestCommandRunner } from "../../../../../contracts/ports/runtime/testCommandRunner.ts";
import type { SelfVerifyPolicy } from "../selfVerifyPolicy.ts";
import type { VerdictObserver } from '../verdictTypes/verdictObserver.ts';
import type { FakeCompletionProbe } from "./fakeCompletionProbe.ts";

/** 装饰器装配项（全部由组合根注入）。 */
export interface SelfVerifyWiring {
  readonly budget?: VerificationBudget;
  /** 受控预算（命令 / 超时 / 输出上限 / 冷却 / 次数 / 摘要行数）。 */
  readonly policy: SelfVerifyPolicy;
  readonly configuredCommand?: string | undefined;
  /** 装配期工作区根（**回落值**；调用期 `context.workspaceRoot` 非空时以它为准，子代理即靠此隔离）。 */
  readonly workspaceRoot: string;
  /** 以实际执行根为准，子工作树不能复用父树证据。 */
  readonly observeRevision?: ((workspaceRoot: string, signal?: AbortSignal) => Promise<string | undefined>) | undefined;
  /** 受控命令执行器（生产用 `ShellTestCommandRunner`，单测注入替身）。 */
  readonly runner: TestCommandRunner;
  /** 触发器：该工具调用是否构成本回合的「改了源码」。 */
  readonly shouldVerify: (toolName: string, args: Readonly<Record<string, unknown>>) => boolean;
  /** 可选的假完成探测（装配处用 `SelfChecklist` 构造）。 */
  readonly probeFakeCompletion?: FakeCompletionProbe | undefined;
  /** 可注入时钟（单测用；缺省 `Date.now`）。 */
  readonly now?: (() => number) | undefined;
  /** 可选的决策引擎（Laya）：跑测试前做一次 noul 预判（System-1 廉价信号）。undefined 表示不接。 */
  readonly verdictPredictor?: DecisionEngine | undefined;
  /** 可选的 verdict 观测回调（shadow 档记录一致性，不阻断主流程）。 */
  readonly verdictObserver?: VerdictObserver | undefined;
  /** 决策引擎生效模式：shadow（仅经 observer 记 telemetry、不回灌）/ enforce（回灌预判供模型同一步使用）。缺省 undefined（不接 verdict 时）。 */
  readonly verdictMode?: 'shadow' | 'enforce' | undefined;
  /** 决策 trace 落盘端口（配对样本：noul 预判 vs 真实测试结果）。缺省 undefined（不落盘）。 */
  readonly verdictTrace?: DecisionTracePort | undefined;
  /**
   * 可选的失败反思记忆（P2）：失败后记录结构化教训，下次同目标写入前回灌。
   * 未注入即零行为（与 verdict 同口径）。
   */
  readonly reflections?: FailureReflectionPort | undefined;
  /** 可选的步骤级过程奖励账本（P3）：记录每次写后测试的真实结果，供离线校准。 */
  readonly processRewards?: ProcessRewardPort | undefined;
}
