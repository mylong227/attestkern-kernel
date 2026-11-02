import type { A2aAgentCard } from './a2aProtocol.ts';
import type { TaskHandler } from './a2aTaskHandler.ts';

/**
 * A2A 服务端端口（组合根装配、消费方观测；实现见 `protocols/a2a/a2aServer.ts`）。
 *
 * 契约层只认端口：`OmniHarnessRuntime.a2a.server` 用本接口，避免契约反向依赖
 * protocols 实现（依赖规则 1）。实现类可以携带更多能力（签名器 / 能力声明表），
 * 但跨层消费面以本端口为准。
 */
export interface A2aServerPort {
  /**
   * 登记任务委托处理器（私有委托面与 A2A v1 共用同一入口）。
   * 未登记时服务端对入站委托 fail-closed 报错。
   */
  setTaskHandler(handler: TaskHandler): void;
  /**
   * 设置 A2A v1.0 AgentCard（`agent/getCard` 与 well-known 端点同源返回）。
   * 未设置时取卡方法 fail-closed 报错。
   */
  setAgentCard(card: A2aAgentCard): void;
  /** 取当前 AgentCard（与 well-known 同一取卡方法，保证两份一致）。 */
  getAgentCard(): Promise<A2aAgentCard>;
}
