import type { McpInputRequiredContext } from "./mcpInputRequiredPort/mcpInputRequiredContext.ts";
export type { McpInputRequiredContext } from "./mcpInputRequiredPort/mcpInputRequiredContext.ts";
export type { McpInputRequiredDecision } from "./mcpInputRequiredPort/mcpInputRequiredDecision.ts";

import type { McpInputRequiredDecision } from "./mcpInputRequiredPort/mcpInputRequiredDecision.ts";

/**
 * @beta
 * 服务端 MRTR live handler 端口（审批 / `ask_user` / 其它需要人机的工具）。
 *
 * ## fail-closed 语义
 *
 * - 客户端未声明所需能力（如 `elicitation`）时，服务端**拒绝**发 `input_required`
 *   （规范：MUST NOT 发送客户端未声明支持的请求），返回 `-32021`；
 * - legacy（无每请求 `_meta`）客户端没有能力声明位，handler 应返回 `allow` 让旧路径继续，
 *   或返回 `deny`；**不得**对 legacy 客户端发 MRTR；
 * - 没有注入本端口时服务端完全不产生 `input_required`（旧行为零变化）。
 */
export interface McpInputRequiredPort {
  /** 端口名（日志/诊断用）。 */
  readonly name: string;

  /**
   * 只为无状态、无副作用的查询显式声明可接受的回答键。缺省必须有签名状态。
   * 无状态回答只能产生直接响应、拒绝或新问题，不能授权工具执行。
   */
  statelessInputKeys?(name: string): readonly string[] | undefined;

  /**
   * 评估一次工具调用是否需要额外输入。
   * @param context 调用、能力与重试回答。
   * @returns 裁决（allow / deny / respond / input_required）。
   */
  evaluate(context: McpInputRequiredContext): Promise<McpInputRequiredDecision>;
}
