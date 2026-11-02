import type { A2aCapability, DelegateRequest, DelegateResult } from './a2aProtocol.ts';

/**
 * A2A 客户端端口（发起对等委托；实现见 `protocols/a2a/a2aClient.ts`）。
 *
 * 嵌入方经 `OmniHarnessRuntime.a2a.client` 自行装配委托工具时只依赖本端口，
 * 不感知 JSON-RPC 关联、超时与签名等实现细节（依赖规则 1）。
 */
export interface A2aClientPort {
  /**
   * 向对端声明本端能力（可选签名）。
   * @param agentId 本端 agent 标识。
   * @param capabilities 本端可被委托的能力清单。
   */
  declareCapabilities(agentId: string, capabilities: readonly A2aCapability[]): Promise<void>;
  /**
   * 委托一个任务给对端，返回执行结果。
   * fail-closed：验签失败 / 超时 / 远端错误均抛错。
   */
  delegateTask(request: DelegateRequest): Promise<DelegateResult>;
  /** 关闭底层传输并拒绝全部挂起调用。 */
  close(): void;
}
