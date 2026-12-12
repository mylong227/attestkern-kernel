import type { ToolResultMachineFields } from '../../tool/tool/toolResultMachineFields.ts';

/** 执行观察（R4/p03-4；结果字段与 `tool_result` 事件同构）。 */
export interface McpToolExecutionObservation {
  /** 伪会话 id。 */
  readonly sessionId: string;
  /** 调用 id（与裁决配对）。 */
  readonly callId: string;
  /** 工具名。 */
  readonly toolName: string;
  /** 工具入参（与 `tool_call` 事件一致）。 */
  readonly args: Readonly<Record<string, unknown>>;
  /** 是否成功。 */
  readonly ok: boolean;
  /** 成功输出（已截断，与回给客户端的形态一致）。 */
  readonly output?: string | undefined;
  /** 失败文本（已截断）。 */
  readonly error?: string | undefined;
  /** 机读字段（真实退出码 / 失败机读码）。 */
  readonly machine?: ToolResultMachineFields | undefined;
  /** ISO 时间戳。 */
  readonly at: string;
}