import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';

/** 审批 MRTR handler 选项。 */
export interface McpApprovalInputHandlerOptions {
  /** 需要走 MRTR 的工具名（缺省全部工具；给空数组表示不接管任何工具）。 */
  readonly toolNames?: readonly string[] | undefined;
  /** 每一步的说明文案（缺省按工具名生成）。 */
  readonly messageOf?: ((call: ToolCall) => string) | undefined;
}
