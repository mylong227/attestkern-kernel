import type { McpInputHandler, McpInputRequest, McpInputResponse } from '../../contracts/ports/mcp/mcpInputHandler.ts';
import type { HostResumeGate } from '../../contracts/ports/host/hostResumeGate.ts';
import type { HostPendingRequests } from '../../contracts/ports/host/hostPendingRequests.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';

/** MRTR 输入桥：内核调用走 R1 持久挂起恢复，独立客户端走宿主回答器。 */
export class McpMrtrResumeBridge {
  /**
   * 取已认证并经 StoragePort 往返的现场，补入首个重试请求，避免再次发起原始调用。
   * @param resume 宿主恢复现场读取端口（阶段3步骤3.4-c3-g，经 host.resume 注入）。
   */
  public static resume(resume: HostResumeGate): { readonly inputResponses: Record<string, unknown>; readonly requestState?: string } | undefined {
    const command = resume.currentTool()?.resume;
    const context = command?.continuation;
    if (context === undefined) return undefined;
    const check = Shape.objectOf({ protocol: Shape.literal('mcp'), requestState: Shape.optional(Shape.isString), requests: Shape.arrayOf(Shape.objectOf({ id: Shape.isString })) });
    if (!check(context)) throw new AttestError(ErrorCode.RESUME_INVALID, 'MRTR 恢复现场损坏');
    const ids = new Set(context.requests.map((request) => request.id));
    const responses = command?.action === 'approve' ? Object.fromEntries([...ids].map((id) => [id, { accept: true, content: true }])) : command?.overrideArgs?.['inputResponses'];
    if (!Shape.isObject(responses) || ids.size !== context.requests.length || Object.keys(responses).length !== ids.size || [...ids].some((id) => !Object.hasOwn(responses, id))) {
      throw new AttestError(ErrorCode.RESUME_INVALID, 'MRTR 恢复须逐项提供 inputResponses');
    }
    return { inputResponses: responses, ...(context.requestState === undefined ? {} : { requestState: context.requestState }) };
  }

  /**
   * @param delegate 独立客户端回答器（内核调用由 R1 接管）。
   * @param resume 宿主恢复现场读取端口（阶段3步骤3.4-c3-g，经 host.resume 注入）。
   * @param pending 宿主挂起请求构造端口（阶段3步骤3.4-c3-g，经 host.pending 注入）。
   */
  public constructor(
    private readonly delegate: McpInputHandler | undefined,
    private readonly resume: HostResumeGate,
    private readonly pending: HostPendingRequests,
  ) {}

  /** 保存当前工具的协议现场并挂起；无内核上下文时委托宿主回答。 */
  public async resolve(requests: readonly McpInputRequest[], context?: { readonly requestState?: string | undefined }): Promise<readonly McpInputResponse[]> {
    const tool = this.resume.currentTool();
    if (tool !== undefined) {
      throw new ApprovalSuspendedError(this.pending.approval({
        requestId: tool.call.id, toolName: tool.call.name, args: tool.call.arguments,
        kind: 'question', target: requests.map((request) => request.prompt ?? request.id).join('; '),
        continuation: { protocol: 'mcp', requests, ...(context?.requestState === undefined ? {} : { requestState: context.requestState }) },
      }));
    }
    if (this.delegate === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, 'MRTR 桥未注入宿主回答器：fail-closed 拒绝');
    }
    const tokens = new Map<string, string>();
    const decorated = requests.map((request) => {
      const token = this.pending.newResumeToken();
      tokens.set(request.id, token);
      return {
        ...request,
        raw: {
          pendingRequest: {
            requestId: request.id,
            kind: 'question',
            toolName: 'mcp',
            target: request.prompt ?? request.id,
            payloadDigest: this.pending.digestOf(undefined),
            createdAtMs: Date.now(),
            resumeToken: token,
          },
          origin: request.raw,
        },
      };
    });
    const responses = await this.delegate.resolve(decorated, context);
    return responses.map((response) => McpMrtrResumeBridge.unwrap(response, tokens));
  }

  /** 拆包：ResumeCommand 形状回答校验 token 后还原值；普通回答原样透传。 */
  private static unwrap(
    response: McpInputResponse,
    tokens: ReadonlyMap<string, string>,
  ): McpInputResponse {
    const value = response.value;
    if (!Shape.isObject(value)) return response;
    const args = value['overrideArgs'];
    const check = Shape.objectOf({ action: Shape.isString, resumeToken: Shape.isString });
    if (!check(value)) return response;
    const command = value;
    const token = tokens.get(response.id);
    if (token === undefined || command.resumeToken !== token) {
      throw new AttestError(ErrorCode.RESUME_INVALID, `MRTR 回答 token 不符（requestId=${response.id}）`);
    }
    if (!['approve', 'deny', 'override'].includes(command.action)) throw new AttestError(ErrorCode.RESUME_INVALID, 'MRTR 恢复动作无效');
    if (command.action === 'override') {
      if (!Shape.isObject(args)) throw new AttestError(ErrorCode.RESUME_INVALID, 'MRTR override 须提供对象参数');
      return { id: response.id, value: args };
    }
    return { id: response.id, value: command.action === 'approve' };
  }
}

