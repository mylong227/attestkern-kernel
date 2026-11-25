import type { AcpToolCallContent } from "./acpToolCallContent.ts";
import type { AcpToolCallStatus } from "./acpToolCallStatus.ts";
import type { AcpToolKind } from "./acpToolKind.ts";

/** 工具调用 / 工具调用更新。 */
export interface AcpToolCallUpdate {
  /** 会话内唯一工具调用 id（与 tool_result 配对）。 */
  readonly toolCallId: string;
  /** 人类可读标题。 */
  readonly title?: string | undefined;
  /** 工具程序名。 */
  readonly name?: string | undefined;
  /** 工具类别。 */
  readonly kind?: AcpToolKind | undefined;
  /** 当前状态。 */
  readonly status?: AcpToolCallStatus | undefined;
  /** 产出的内容。 */
  readonly content?: readonly AcpToolCallContent[] | undefined;
  /** 原始入参。 */
  readonly rawInput?: unknown;
  /** 原始产出。 */
  readonly rawOutput?: unknown;
  /** 涉及的文件位置。 */
  readonly locations?: readonly { readonly path: string; readonly line?: number }[] | undefined;
}
