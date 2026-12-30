import type { AgentPort } from '../runtime/agent/agentPort.ts';
import type { AttestRuntime } from '../composition/attestRuntime.ts';
import type { EventPort } from '../runtime/eventPort.ts';
import type { ToolPort } from '../tool/tool/toolPort.ts';
import type { SubagentPortsShape } from './subagentPortsShape.ts';

/** 内部派生入口由宿主提供装配能力。子任务仅选择工具视图、轨迹接收方和执行限制。 */
export interface SubagentExecutionPorts extends SubagentPortsShape {
  readonly childRuntime: {
    createAgent(runtime: AttestRuntime): AgentPort;
    build(
      ports: SubagentPortsShape,
      tools: ToolPort,
      events: EventPort,
      maxSteps: number,
      signal?: AbortSignal,
      inheritedTask?: string,
      trackWrites?: boolean,
    ): AttestRuntime;
  };
}
