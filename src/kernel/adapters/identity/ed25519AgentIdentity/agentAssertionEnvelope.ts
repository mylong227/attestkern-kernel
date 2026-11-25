
/** 断言信封结构（base64url 序列化）。 */
export interface AgentAssertionEnvelope {
  agent_runtime_id: string;
  task_id: string;
  timestamp: string;
  signature: string;
}
