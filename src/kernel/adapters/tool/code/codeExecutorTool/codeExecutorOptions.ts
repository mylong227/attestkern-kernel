import type { ToolCall } from '../../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../../contracts/ports/tool/tool/toolResult.ts';

/**
 * @beta
 * 代码执行器选项：门禁 + 工具端口（程序内调用同样过门禁）。
 */
export interface CodeExecutorOptions {
  /** 门禁窄接口（结构化）：仅依赖单次裁决能力，不直依 core 具体类（P3.2 分层）。 */
  readonly gate: { gate(call: ToolCall, sessionId: string, signal?: AbortSignal): Promise<ToolResult | undefined> };
  /** 工具端口：程序内 call("tool", args) 的执行后端。 */
  readonly tools: ToolPort;
  /** 单次执行的硬超时（毫秒，缺省 `CodeInterpreter.DEFAULT_TIMEOUT_MS`）。 */
  readonly timeoutMs?: number | undefined;
  /**
   * 程序内**禁止**调用的工具（缺省：治理类、run_code 和所有再派生入口）。
   *
   * 为什么需要：内层门禁拿不到 RBAC 角色（组合根先建工具、后建运行时策略），
   * 若不在这里硬拦，`editor` 可用 run_code 调 `rollback` 绕过"仅 admin"的治理约束；
   * 同时禁止递归 run_code，避免程序内无限嵌套执行器。
   */
  readonly deniedTools?: readonly string[] | undefined;
}
