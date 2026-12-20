import type { McpCallToolResult } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { HostResumeGate } from '../../contracts/ports/host/hostResumeGate.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { McpMrtrResumeBridge } from './mcpMrtrResumeBridge.ts';
import { McpMrtrAnswers } from './mcpMrtrAnswers.ts';
import { McpTaskLoop } from './mcpTaskLoop.ts';
import { McpContentBlocks } from './mcpContentBlocks.ts';
import { z } from 'zod';

/** SDK 与无状态客户端共用的最新版 tools/call 对话；统一 MRTR 恢复和延迟任务结果。 */
export class McpToolConversation {
  private static readonly required = Shape.objectOf({ resultType: Shape.literal('input_required'), inputRequests: Shape.optional(Shape.isObject), requestState: Shape.optional(Shape.isString) });
  private static readonly complete = Shape.objectOf({ content: Shape.isArray, isError: Shape.optional(Shape.isBoolean), structuredContent: Shape.optional(Shape.isObject) });
  /** SDK 扩展显式 schema 路径与无状态客户端共用同一边界守卫。 */
  public static readonly resultSchema = z.custom<unknown>((value) => McpToolConversation.required(value) || McpToolConversation.complete(value) || (Shape.objectOf({ resultType: Shape.literal('task') })(value) && McpTaskLoop.recordOf(value) !== undefined));
  private constructor() {}

  /**
   * @param send 单次协议请求。@param request 原始工具参数。@param answers 外部输入端口。
   * @param resume 宿主恢复现场读取端口（阶段3步骤3.4-c3-g，经 host.resume 注入）。
   * @returns 工具结果或任务句柄。
   */
  public static async call(send: (params: Record<string, unknown>) => Promise<unknown>, request: { name: string; args: Record<string, unknown> }, answers: McpMrtrAnswers, resume: HostResumeGate): Promise<McpCallToolResult> {
    let result = await send({ name: request.name, arguments: request.args, ...McpMrtrResumeBridge.resume(resume) });
    for (let round = 0; round < 3; round += 1) {
      if (!Shape.objectOf({ resultType: Shape.literal('input_required') })(result)) break;
      if (!McpToolConversation.required(result)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP_INPUT_REQUIRED: inputRequests/requestState 非法');
      if (result.inputRequests === undefined && result.requestState === undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP_INPUT_REQUIRED: 没有 inputRequests/requestState');
      const responses = await answers.responsesFor(McpMrtrAnswers.requestsOf(result.inputRequests), { requestState: result.requestState });
      result = await send({ name: request.name, arguments: request.args, ...(responses === undefined ? {} : { inputResponses: responses }), ...(result.requestState === undefined ? {} : { requestState: result.requestState }) });
    }
    if (Shape.objectOf({ resultType: Shape.literal('input_required') })(result)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP_INPUT_REQUIRED: MRTR 重试 3 轮后仍要求输入');
    if (Shape.objectOf({ resultType: Shape.literal('task') })(result)) {
      const task = McpTaskLoop.recordOf(result);
      if (task === undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP 延迟任务快照非法');
      return { content: [], isError: false, task };
    }
    if (Shape.objectOf({ resultType: Shape.isString })(result) && result.resultType !== 'complete') throw new AttestError(ErrorCode.NOT_SUPPORTED, 'MCP 未知结果类型');
    if (!McpToolConversation.complete(result)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'MCP 最终工具结果非法');
    const structured = result.structuredContent;
    return { content: McpContentBlocks.normalizeAll(result.content), isError: result.isError === true, ...(structured === undefined ? {} : { structuredContent: structured }) };
  }
}
