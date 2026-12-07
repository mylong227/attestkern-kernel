import type { McpInputHandler, McpInputRequest, McpInputResponse } from '../../contracts/ports/mcp/mcpInputHandler.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';
import { createHash, randomBytes } from 'node:crypto';

/**
 * MRTR ↔ R1 桥（R4'）：把 MCP `input_required` 的输入请求以**挂起恢复**语义交给宿主。
 *
 * 形态对齐 R1 `ResumeCommand`：宿主先收到挂起视图（含 resumeToken，随 `raw` 下发），
 * 裁决回来时若回答携带 `ResumeCommand` 形状则按 token 校验后拆出真实值（approve=true /
 * deny=false / override=overrideArgs）；普通回答原样透传。伪造 token fail-closed
 * 拒绝（RESUME_INVALID）。协议侧无 SessionRecorder——审计由宿主在回答器里落账，
 * 本桥只做形状桥接与 token 校验。
 */
export class McpMrtrResumeBridge {
  /** digest 规则与内核 PendingRequestFactory 同构（sha256 键序规范化；协议侧不 import kernel）。 */
  private static digestOf(args: unknown): string {
    const keys = Object.keys(args ?? {}).sort();
    const canonical = keys
      .map((key) => `${key}=${JSON.stringify((args as Record<string, unknown>)?.[key] ?? null)}`)
      .join('&');
    return createHash('sha256').update(canonical).digest('hex');
  }

  private static newToken(): string {
    return randomBytes(16).toString('hex');
  }

  /** 在途挂起（requestId -> token）。 */
  private readonly outstanding = new Map<string, string>();

  /**
   * @param delegate 宿主的最终回答回路（UI/CLI/脚本）；无则整桥 fail-closed（抛 NOT_CONFIGURED）。
   */
  public constructor(private readonly delegate: McpInputHandler | undefined) {}

  /**
   * MRTR 输入回路：把请求桥为挂起 → 等宿主回答 → 构造回答。
   * @param requests server 的输入请求（非空）。
   * @returns 回答列表（与请求同序）。
   * @throws OmniError 无 delegate（NOT_CONFIGURED）或回答 token 不符（RESUME_INVALID）。
   */
  public async resolve(requests: readonly McpInputRequest[]): Promise<readonly McpInputResponse[]> {
    if (this.delegate === undefined) {
      throw new OmniError(ErrorCode.NOT_CONFIGURED, 'MRTR 桥未注入宿主回答器：fail-closed 拒绝');
    }
    const tokens = new Map<string, string>();
    const decorated = requests.map((request) => {
      const token = McpMrtrResumeBridge.newToken();
      tokens.set(request.id, token);
      this.outstanding.set(request.id, token);
      return {
        ...request,
        raw: {
          pendingRequest: {
            requestId: request.id,
            kind: 'question',
            toolName: 'mcp',
            target: request.prompt ?? request.id,
            payloadDigest: McpMrtrResumeBridge.digestOf(undefined),
            createdAtMs: Date.now(),
            resumeToken: token,
          },
          origin: request.raw,
        },
      };
    });
    try {
      const responses = await this.delegate.resolve(decorated);
      return responses.map((response) => McpMrtrResumeBridge.unwrap(response, tokens));
    } finally {
      for (const id of tokens.keys()) this.outstanding.delete(id);
    }
  }

  /** 拆包：ResumeCommand 形状回答校验 token 后还原值；普通回答原样透传。 */
  private static unwrap(
    response: McpInputResponse,
    tokens: ReadonlyMap<string, string>,
  ): McpInputResponse {
    const value = response.value;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return response;
    const command = value as { action?: unknown; resumeToken?: unknown; overrideArgs?: unknown };
    if (typeof command.action !== 'string' || typeof command.resumeToken !== 'string') {
      return response;
    }
    const token = tokens.get(response.id);
    if (token === undefined || command.resumeToken !== token) {
      throw new OmniError(ErrorCode.RESUME_INVALID, `MRTR 回答 token 不符（requestId=${response.id}）`);
    }
    if (command.action === 'override' && command.overrideArgs !== undefined) {
      return { id: response.id, value: command.overrideArgs };
    }
    return { id: response.id, value: command.action === 'approve' };
  }
}

