import type { DelegationToken } from '../../../contracts/ports/runtime/delegation/delegationToken.ts';
import type { DelegationUsage } from '../../../contracts/ports/runtime/delegation/delegationUsage.ts';

/**
 * @beta
 * 子智能体任务请求。
 */
export interface SubagentRequest {
  readonly task: string;
  readonly parentSessionId: string;
  readonly depth: number;
  /** 触发派生的工具调用 id（alpha.21；编队可用它把运行中车道映射到子会话）。 */
  readonly callId?: string | undefined;
  /** 授权给子智能体的工具名；不传则继承父工具集（自动剔除 subagent）。 */
  readonly tools?: readonly string[] | undefined;
  /**
   * 父会话取消信号（可选）：已取消则不派生；派生后在飞模型请求随父取消一并中止。
   * 缺省 undefined＝不传播取消（库调用方自行决定）。
   */
  readonly signal?: AbortSignal | undefined;
  /** 委派令牌（可选）：子代工具层按 authority.scopes 再收窄。 */
  readonly delegation?: DelegationToken | undefined;
  /** 共享父调用预算（子代与父消耗同一计数器）。 */
  readonly delegationUsage?: DelegationUsage | undefined;
  /**
   * 数据信道（M103 双通道，可选）：父代理传给子代的**不透明值**——子代经 `get_variable`
   * 工具按键读取（读取即工具调用，落事件流过门禁可审计）。与 `task` 指令信道分流
   * （Multi-CaMeL boundary laundering 防御）。缺省 undefined = 不注入信道工具（零行为变更）。
   */
  readonly variables?: Readonly<Record<string, unknown>> | undefined;
}
