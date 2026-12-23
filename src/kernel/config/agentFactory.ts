import { Agent } from '../composition/agent.ts';
import type { AgentFactoryPort } from '../../contracts/ports/runtime/agent/agentFactoryPort.ts';
import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';

/**
 * Agent 工厂（组合根）：实现 {@link AgentFactoryPort}，按运行时构造 {@link Agent} 实例。
 * 置于 config/ 组合根——允许 import core 具体实现，供 adapters 经端口注入取得 Agent，
 * 避免 adapters 直接依赖 core（P1 分层解耦）。
 */
export class AgentFactory implements AgentFactoryPort<AttestRuntime> {
  /**
   * 构造一个 Agent 实例。
   * @param runtime 运行时组合根
   * @returns Agent 端口实例
   */
  public create(runtime: AttestRuntime): AgentPort {
    return new Agent(runtime);
  }
}
