import type { McpClientPort } from '../../contracts/ports/mcp/mcpClientPort.ts';
import type { McpCallToolResult } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import { McpTaskLoop } from './mcpTaskLoop.ts';
import { McpContentBlocks } from './mcpContentBlocks.ts';

/** 将延迟 MCP 工具结果驱动到终态，输入挂起沿用内核恢复协议。 */
export class McpTaskDriver {
  private constructor() {}

  /**
   * @param client 远端端口。@param request 工具调用。@param context 内核执行现场。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：恢复现场 / 挂起请求经此注入。
   * @returns 最终结果。
   */
  public static async call(client: McpClientPort, request: { name: string; args: Record<string, unknown> }, context: ToolContext, host: HostFacade): Promise<McpCallToolResult> {
    const tool = host.resume.currentTool(); const continuation = tool?.resume?.continuation;
    const restored = Shape.objectOf({ protocol: Shape.literal('mcp-task'), taskId: Shape.isString, inputDigest: Shape.isString })(continuation) ? continuation : undefined;
    const result = restored === undefined ? await client.callTool(request.name, request.args, context.ctxIsolation, context.signal) : { content: [], isError: false, task: { taskId: restored.taskId, status: 'working' as const } };
    if (result.task === undefined) return result;
    const get = client.getTask; const update = client.updateTask;
    if (get === undefined) throw new AttestError(ErrorCode.NOT_SUPPORTED, 'MCP task 结果缺少 tasks/get 执行端口');
    const taskId = result.task.taskId; let consumed = false;
    try {
      const terminal = await McpTaskLoop.waitForTerminal({
        get: (id, signal) => get.call(client, id, signal),
        ...(update === undefined ? {} : { update: (id: string, input: unknown, signal?: AbortSignal) => update.call(client, id, input, signal) }),
        onInputRequired: async (input) => {
          if (restored !== undefined && !consumed) {
            consumed = true;
            const responses = tool?.resume?.overrideArgs?.['inputResponses'];
            if (host.pending.digestOf(input) !== restored.inputDigest || !Shape.isObject(responses)) throw new AttestError(ErrorCode.RESUME_INVALID, 'MCP task 输入已漂移或缺少 inputResponses');
            return responses;
          }
          if (tool === undefined) throw new AttestError(ErrorCode.NOT_CONFIGURED, 'MCP task 输入需要内核工具上下文');
          throw new ApprovalSuspendedError(host.pending.approval({ requestId: tool.call.id, toolName: tool.call.name, args: tool.call.arguments, kind: 'task_input', target: taskId,
            continuation: { protocol: 'mcp-task', taskId, inputDigest: host.pending.digestOf(input), inputRequests: input },
          }));
        },
      }, taskId, { signal: context.signal, pending: host.pending });
      if (terminal.status !== 'completed') return { content: [{ type: 'text', text: terminal.error?.message ?? `MCP task ${terminal.status}` }], isError: true };
      const shape = Shape.objectOf({ content: Shape.isArray, isError: Shape.optional(Shape.isBoolean) });
      if (!shape(terminal.result)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP task 最终工具结果非法');
      client.validateToolResult?.(request.name, terminal.result);
      return { ...terminal.result, content: McpContentBlocks.normalizeAll(terminal.result.content), isError: terminal.result.isError === true };
    } catch (error) {
      if (context.signal?.aborted === true || (error instanceof AttestError && error.code === ErrorCode.TIMEOUT)) {
        try {
          void client.cancelTask?.(taskId).catch(() => undefined);
        } catch {
          // 取消只是尽力清理；同步抛错也不得覆盖原始唯一错误。
        }
      }
      throw error;
    }
  }
}
