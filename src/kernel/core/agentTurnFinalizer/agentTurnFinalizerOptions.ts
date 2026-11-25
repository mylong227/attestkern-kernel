import type { OmniHarnessRuntime } from "../../../contracts/ports/composition/omniHarnessRuntime.ts";
import type { AgentSessionRuntime } from "../agentSessionRuntime.ts";
import type { LongHorizonCoordinator } from "../longHorizonCoordinator.ts";
import { SteeringQueue } from "../steering/steeringQueue.ts";

/** 收尾协作者装配项（Agent 构造期注入）。 */
export interface AgentTurnFinalizerOptions {
  /** 运行时组合根（turnDiff / retrieval / contextCacheReadout 读数）。 */
  readonly runtime: OmniHarnessRuntime;
  /** 长时程协议协调器（回合末 append 进度行）。 */
  readonly longHorizon: LongHorizonCoordinator;
  /** 会话资源运行时（落盘与反登记）。 */
  readonly sessions: AgentSessionRuntime;
  /** 插话队列（回合结束释放未消费项）。 */
  readonly steering: SteeringQueue;
}
