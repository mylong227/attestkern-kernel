import type { PreparedToolResult } from '../loop/toolResultPipeline/preparedToolResult.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';

/** 工具输出必须在落账前完成打码、隔离与外溢。 */
export interface ToolResultPipelinePort {
  prepare(toolName: string, result: ToolResult, sessionId: string): Promise<PreparedToolResult>;
}
