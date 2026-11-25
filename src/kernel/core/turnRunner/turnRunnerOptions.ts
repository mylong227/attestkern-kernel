import type { SessionRecorder } from "../sessionRecorder.ts";
import type { SteeringItem } from "../steering/steeringQueue.ts";
import type { StepRunner } from "../stepRunner.ts";
import type { TurnPolicy } from "../turn/turnPolicy.ts";
import type { TurnCompletionServices } from "./turnCompletionServices.ts";
import type { TurnServices } from "./turnServices.ts";

/**
 * 回合执行器装配项：**6 项**（执行器 / 记录器 / 策略 / 服务 / 完成判定 / 插话）。
 *
 * 2026-11-22 收敛：旧接口有 19 个可选协作者，回合行为是它们的笛卡尔积。
 * 现在按「策略 / 服务 / 完成判定」分组，新增能力优先进组内端口或中间件，
 * 不再往顶层加字段（`drift:check` 的 `core.turnRunnerOptions` 锁定上限）。
 */
export interface TurnRunnerOptions {
  /** 单步执行器（模型请求 + 工具执行的编排入口）。 */
  readonly stepRunner: StepRunner;
  /** 会话记录器（事件流事实源与广播出口）。 */
  readonly recorder: SessionRecorder;
  /** 回合策略（步数 / 预算 / 成本信封 / 失控护栏）。 */
  readonly policy: TurnPolicy;
  /** 本回合协作对象（缺省空对象 = 全部关闭）。 */
  readonly services?: TurnServices | undefined;
  /** 完成判定端口（缺省空对象 = 无闸门/审查/待办）。 */
  readonly completion?: TurnCompletionServices | undefined;
  /** 回合中 steering 队列（A8，可选）：只在步边界消费一条用户追加指令。 */
  readonly steering?: (() => SteeringItem | undefined) | undefined;
}
