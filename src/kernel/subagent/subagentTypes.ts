import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type { DelegationToken, DelegationUsage } from '../../contracts/ports/runtime/delegation.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * @beta
 * 子智能体工具名（需在子代工具集中剔除，防进程内递归）。
 */
export const SUBAGENT_TOOL_NAME = TOOL_NAMES.subagent;

/**
 * @beta
 * 默认最大派生深度（1 = 主会话，2 = 允许一层子智能体）。
 */
export const DEFAULT_MAX_DEPTH = 2;

/**
 * @beta
 * 默认并发上限（**单一来源**：`SubagentOrchestrator` 直接引用本常量，不再自留一份）。
 *
 * 口径更正（2026-09-26 审计 F19）：本常量原为 4 且**无人引用**，而编排器自留了一份 16 ——
 * 「文档写的默认」与「真实默认」长期不一致。现按事实统一为 16（成熟产品量级，可被 config 覆盖）。
 */
export const DEFAULT_MAX_CONCURRENCY = 16;

/**
 * @beta
 * 默认子智能体步数上限（独立于主会话 maxSteps，防单个子任务失控）。
 */
export const DEFAULT_SUBAGENT_MAX_STEPS = 0;

/**
 * @beta
 * 父会话取消时的统一失败文案（子代理 / 工作流 / 目标循环共用，便于调用侧识别「是取消」）。
 */
export const CANCELLED_BY_PARENT_MESSAGE = KernelTexts.get('subagentTypes.CANCELLED_BY_PARENT_MESSAGE.text.1');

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

export type { SubagentOptions } from '../../contracts/ports/subagent/subagentOptions.ts';
export type { SubagentResult } from '../../contracts/ports/subagent/subagentResult.ts';
