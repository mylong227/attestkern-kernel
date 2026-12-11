import type { FileAttachment } from "../../../../contracts/ports/model/model.ts";
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';

/** 经脱敏/外溢/注入隔离/附件外置处理后的结果。 */
export interface PreparedToolResult {
  /** 可安全写入事件流的结果（output/error 已打码、沙箱拒绝已标注）。 */
  readonly result: ToolResult;
  /** 记录用附件（已外置为 path；未启用外置时与原结果一致）。 */
  readonly files: readonly FileAttachment[] | undefined;
}
