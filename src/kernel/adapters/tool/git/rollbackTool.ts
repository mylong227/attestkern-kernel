import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { CheckpointManagerPort } from '../../../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolHandler } from '../../../../contracts/ports/tool/toolHandler.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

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
      if ('previewId' in call.arguments || 'paths' in call.arguments || 'mode' in call.arguments) {
        return { callId: call.id, ok: false, error: '文件恢复范围及确认只能由宿主提交' };
      }
      try {
        const meta = await manager.rollback(ctx.sessionId, label);
        return {
          callId: call.id,
          ok: true,
          output: `已回滚到检查点 ${String(meta.label)}（${String(meta.eventCount)} 事件）` +
            (meta.restored === 'events-only' ? '，仅回退历史，未恢复文件' : ''),
        };
      } catch (error) {
        return {
          callId: call.id,
          ok: false,
          error: error instanceof AttestError && error.code === ErrorCode.CONFLICT
            ? `请由宿主核对并确认恢复范围。\n${ErrorMessage.of(error)}` : ErrorMessage.of(error),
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
