/**
 * MCP MRTR（多轮工具请求）的输入请求解码与宿主回答收集。
 *
 * 服务端在 `tools/call` 返回 `resultType:"input_required"` 时给出 `inputRequests`；
 * 本类把服务端载荷收敛为客户端视图、交给注入的 {@link McpInputHandler} 回答，
 * 再按线缆形状构造 `inputResponses`。未注入回答器时 fail-closed，不自动猜测。
 */
import type {
  McpInputHandler,
  McpInputRequest,
  McpInputResponse,
} from '../../contracts/ports/mcp/mcpInputHandler.ts';
import type { McpInputResponses } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * MRTR 输入请求与回答的编解码器（组合注入宿主回答器）。
 */
export class McpMrtrAnswers {
  /**
   * @param handler 宿主回答器（缺省 fail-closed）。
   */
  public constructor(private readonly handler: McpInputHandler | undefined) {}

  /**
   * 把 server 的 `inputRequests` 收敛为带 id 的请求列表（兼容对象映射与旧数组形态）。
   * @param raw 原始值。
   * @returns 请求列表。
   */
  public static requestsOf(raw: unknown): readonly McpInputRequest[] {
    if (Array.isArray(raw)) {
      return raw.map((entry, index) => McpMrtrAnswers.requestOf(String(index), entry));
    }
    if (typeof raw !== 'object' || raw === null) return [];
    return Object.entries(raw as Record<string, unknown>).map(([id, entry]) =>
      McpMrtrAnswers.requestOf(id, entry),
    );
  }

  /**
   * 把输入请求交给宿主回答器并构造线缆形状的回答映射。
   * @param requests 输入请求列表。
   * @returns 回答映射；请求为空时为 undefined。
   */
  public async responsesFor(
    requests: readonly McpInputRequest[],
    context?: { readonly requestState?: string | undefined },
  ): Promise<McpInputResponses | undefined> {
    if (requests.length === 0) return undefined;
    if (this.handler === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        'MCP_INPUT_REQUIRED: ' + `server 要求补充输入（MRTR），但客户端未配置 inputHandler；` +
          `请在宿主侧注入回答器（无 UI 时 fail-closed，不自动猜测）`,
      );
    }
    const responses = await this.handler.resolve(requests, context);
    const answered = new Set(responses.map((response) => response.id));
    const missing = requests.filter((request) => !answered.has(request.id));
    if (missing.length > 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        'MCP_INPUT_REQUIRED: ' + `输入回路缺少回答：${String(missing.map((request) => request.id).join(', '))}`,
      );
    }
    return McpMrtrAnswers.responsesMapOf(responses);
  }

  /**
   * 单条输入请求 → 客户端视图。
   * @param fallbackId 映射键/序号。
   * @param entry 原始请求对象。
   * @returns 输入请求。
   */
  private static requestOf(fallbackId: string, entry: unknown): McpInputRequest {
    const record =
      typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    const params =
      typeof record['params'] === 'object' && record['params'] !== null
        ? (record['params'] as Record<string, unknown>)
        : record;
    const idCandidate = record['id'] ?? record['requestId'] ?? record['key'] ?? fallbackId;
    const id =
      typeof idCandidate === 'string' && idCandidate !== '' ? idCandidate : String(fallbackId);
    const promptCandidate = params['prompt'] ?? params['message'] ?? params['description'];
    return {
      id,
      ...(typeof promptCandidate === 'string' && promptCandidate !== ''
        ? { prompt: promptCandidate }
        : {}),
      raw: entry,
    };
  }

  /**
   * 回答列表 → 线缆映射（非对象值包装成 accept/content）。
   * @param responses 宿主回答。
   * @returns 线缆形状的 `inputResponses`。
   */
  private static responsesMapOf(
    responses: readonly McpInputResponse[],
  ): McpInputResponses {
    const out: Record<string, unknown> = {};
    for (const response of responses) {
      const value = response.value;
      out[response.id] =
        typeof value === 'object' &&
        value !== null &&
        typeof (value as { readonly action?: unknown }).action === 'string'
          ? value
          : { action: 'accept', content: { answer: value } };
    }
    return out;
  }
}
