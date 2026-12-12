import type { ToolErrorCode } from "./toolResult/toolErrorCode.ts";

/**
 * 工具结果的**机读字段子集**（R4/p03-2，`ToolResult` 的投影）。
 *
 * 为什么单列一个类型：`tool_result` 会话事件是面板/审计/metrics 的唯一输入，而它此前只落
 * 人读的 `output`/`error` 文本——`ok:false + exitCode:undefined` 让
 * `SupervisorHealthSignal.isCommandOutcome` 恒 false，`attestkern.tool.errors` 于是把
 * 「shell 跑红测试（exit=1）」记成工具故障（面板在正常红测时系统性虚高）。
 *
 * 语义边界与 {@link ToolResult.exitCode} / {@link ToolResult.errorCode} 逐字一致：
 * - `exitCode` 只在「子进程确实执行完」时填（超时/被信号终止/起不来不填）；
 * - `errorCode` 是失败的机读大类（值表见 `TOOL_ERROR_CODES`），未填时下游按文案兜底。
 */
export interface ToolResultMachineFields {
  /** 命令类工具的真实退出码（仅「执行完成」时填；非零 ≠ 工具故障）。 */
  readonly exitCode?: number | undefined;
  /** 失败的机读错误码（未填 = 旧工具，下游按文案兜底）。 */
  readonly errorCode?: ToolErrorCode | undefined;
}
