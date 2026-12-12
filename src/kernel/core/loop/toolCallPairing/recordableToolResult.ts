import type { ToolErrorCode } from '../../../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';

/**
 * 结果对象的最小形状（记录动作需要的字段）。
 *
 * R4/p03-2：`exitCode`/`errorCode` 是**机读字段**，必须随结果进 `tool_result` 事件
 * （旧实现只取四个字段，机读字段在配对阶段被整块丢弃 → metrics 读不到 `exitCode`，
 * 红测试仍被记成工具故障）。
 */
export interface RecordableToolResult {
  /** 调用 id。 */
  readonly callId: string;
  /** 是否成功。 */
  readonly ok: boolean;
  /** 成功输出（可选）。 */
  readonly output?: string | undefined;
  /** 失败原因（可选）。 */
  readonly error?: string | undefined;
  /** 命令类工具的真实退出码（可选；仅「执行完成」时有值）。 */
  readonly exitCode?: number | undefined;
  /** 失败的机读错误码（可选）。 */
  readonly errorCode?: ToolErrorCode | undefined;
}
