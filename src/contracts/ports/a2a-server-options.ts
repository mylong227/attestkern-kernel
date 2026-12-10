import type { AgentPort } from './runtime/agent/agentPort.ts';
import type { A2aAgentCard } from './a2a-agent-card.ts';

/** A2A 1.0 JSON-RPC 服务；监听及任务容量来自 defaults/a2a.json。 */
export interface A2aServerOptions {
  readonly agent: AgentPort;
  readonly host?: string;
  readonly port?: number;
  readonly token?: string;
  readonly allowedTenants?: readonly string[];
  readonly maxTasks?: number;
  readonly maxBodyBytes?: number;
  /** 自定义发布卡片必须经宿主信任公钥验签，端点须与实际监听一致。 */
  readonly card?: { readonly value: A2aAgentCard; readonly trustedSpki: string };
}
