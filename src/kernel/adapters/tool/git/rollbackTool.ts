import { ErrorMessage } from '../../../util/errorMessage.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { CheckpointManagerPort } from '../../../../contracts/ports/runtime/checkpointManager.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { ToolHandler } from '../../../../contracts/ports/tool/toolHandler.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/**
 * RollbackTool —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class RollbackTool {
  /**
   * 构造 `rollback` 工具的处理函数（闭包持有 `manager`）。
   * @param manager 检查点管理器（调用方创建并传入，保持零配置依赖）
   * @returns 符合 `ToolHandler` 的处理函数：回滚到指定/最近检查点并返回结果
   */
  public static makeRollbackHandler(manager: CheckpointManagerPort): ToolHandler {
    return async (call: ToolCall, ctx: ToolContext): Promise<ToolResult> => {
      const raw = call.arguments['label'];
      const label = typeof raw === 'string' && raw.length > 0 ? raw : undefined;
      try {
        const meta = await manager.rollback(ctx.sessionId, label);
        return {
          callId: call.id,
          ok: true,
          output: KernelTexts.get('rollbackTool.makeRollbackHandler.output.1', { arg0: String(meta.label), arg1: String(meta.eventCount) }),
        };
      } catch (error) {
        return {
          callId: call.id,
          ok: false,
          error: ErrorMessage.of(error),
        };
      }
    };
  }
}

/** `rollback` 工具定义：回滚当前会话到指定/最近检查点。 */
export const rollbackDefinition: ToolDefinition = {
  name: TOOL_NAMES.rollback,
  description: ToolTexts.description(TOOL_NAMES.rollback),
  parameters: {
    type: 'object',
    properties: {
      label: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.rollback, 'label') },
    },
  },
};
