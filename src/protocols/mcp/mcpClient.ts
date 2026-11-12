import { ErrorMessage, jsonRpc, log, PendingRequests } from '../../kernel/protocolsSupport.ts';
import type { RpcMessage, RpcNotification, RpcRequest, RpcResponse, Transport } from '../../kernel/protocolsSupport.ts';
import { API_VERSION } from '../../contracts/version.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpContentBlocks } from './mcpContentBlocks.ts';
import type {
  McpCallToolResult,
  McpInitializeResult,
  McpPromptDescriptor,
  McpResourceContent,
  McpResourceDescriptor,
  McpToolDescriptor,
} from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpClientPort } from '../../contracts/ports/mcp/mcpClientPort.ts';
import type { TaintAttestation } from '../../contracts/ports/security/contextTaint.ts';
import { KernelTexts } from '../../kernel/protocolsSupport.ts';

/**
 * 服务端 → 客户端反向请求处理器（MCP 2026-07-28：`sampling/createMessage` / `roots/list`）。
 *
 * 为什么需要（2026-11-08 收口）：MCP 的反向请求是**服务端能力**的一半——服务端可以让客户端
 * 代为采样（把 LLM 补全委托给宿主），也可以查询客户端声明的 roots。此前 `McpClient` 一律回
 * `-32601 方法不存在`：客户端永远不会被服务端当成「支持 sampling 的宿主」，该能力面事实上
 * 不可用。现由调用方按需注入；未注入时保持原语义（显式回方法不存在，绝不让对端等到超时）。
 */
export interface McpServerRequestHandlers {
  /** 处理 `sampling/createMessage`（参数原样透传，返回值作为 JSON-RPC result）。 */
  readonly sampling?: ((params: unknown) => Promise<unknown>) | undefined;
  /** 处理 `roots/list`。 */
  readonly roots?: ((params: unknown) => Promise<unknown>) | undefined;
  /** 兜底：其它服务端发起的方法；缺省回 `-32601`。 */
  readonly fallback?: ((method: string, params: unknown) => Promise<unknown>) | undefined;
}

/**
 * @beta
 * MCP 客户端选项。
 */
export interface McpClientOptions {
  readonly transport: Transport;
  /** 请求超时（毫秒，默认 10000）。 */
  readonly timeoutMs?: number | undefined;
  /** 反向请求处理器（缺省 = 客户端不支持服务端发起的方法）。 */
  readonly serverRequests?: McpServerRequestHandlers | undefined;
  /** 客户端名称/版本（进 `initialize` 的 `clientInfo`；缺省 `omniharness-kernel`）。 */
  readonly clientInfo?: { readonly name: string; readonly version: string } | undefined;
}

/**
 * @beta
 * MCP 客户端：连接单个 MCP 服务器，握手 → 列工具 → 调工具。
 *
 * 2026-10-02 起实现 ports 层 {@link McpClientPort}（客户端方向迁官方 SDK 的前置）：
 * 本类从「网关直接吃的具体类」降级为**手写回退实现**，方法面与语义不变。
 */
export class McpClient implements McpClientPort {
  private readonly pending = new PendingRequests<number, RpcResponse>();
  private nextId = 1;
  /** 是否已关闭（关闭后拒绝新请求，并立即拒绝全部在途请求）。 */
  private closed = false;
  /** 工具列表变化监听（可缺省；`notifications/tools/list_changed` 到达时触发）。 */
  private toolsChanged: (() => void) | undefined;

  public constructor(private readonly options: McpClientOptions) {
    options.transport.onMessage((message) => this.handle(message));
  }

  /**
   * 订阅工具列表变化通知（MCP `notifications/tools/list_changed`）。
   * @param listener 变化回调（重复注册以最后一次为准）。
   * @returns 无返回值。
   */
  public onToolsChanged(listener: () => void): void {
    this.toolsChanged = listener;
  }

  /**
   * 关闭客户端：立即拒绝全部在途请求（fail-fast），此后拒绝新请求。
   *
   * 为什么必须显式提供：`Transport` 契约只有 `onMessage` / `send`，**没有关闭通知**
   * ⇒ 传输侧结束（stdio 结束、对端进程退出）时，在途请求只能各自等超时定时器（默认 10s）才会被拒，
   * 调用方在这段时间里拿不到任何信号、表现为「卡住」。调用方在结束连接时应调用本方法。
   * 幂等：重复调用无副作用。
   * @param reason 拒绝原因（用于错误消息）。
   * @returns 无返回值。
   */
  public close(reason = KernelTexts.get('mcpClient.close.text.1')): void {
    this.closed = true;
    this.pending.failAll(new Error(reason));
  }

  /**
   * 握手，返回服务端信息与能力。
   *
   * 会把**本客户端的反向能力**如实声明进 `capabilities`：注入了 `sampling` / `roots`
   * 处理器才声明对应能力（声明了却没人处理，服务端会真的发请求过来，只会拿到内部错误）。
   */
  public async initialize(): Promise<McpInitializeResult> {
    const handlers = this.options.serverRequests;
    const capabilities = {
      ...(handlers?.sampling !== undefined ? { sampling: {} } : {}),
      ...(handlers?.roots !== undefined ? { roots: { listChanged: false } } : {}),
    };
    const clientInfo = this.options.clientInfo ?? {
      name: 'omniharness-kernel',
      version: API_VERSION,
    };
    const result = await this.request(McpProtocol.METHOD_INITIALIZE, {
      protocolVersion: McpProtocol.PROTOCOL_VERSION,
      capabilities,
      clientInfo,
    });
    // 2026-11-12 审计 P1（M50）：MCP 规范要求 initialize 响应之后、任何其它请求之前
    // 发 `notifications/initialized`。旧实现漏发——严格服务器（含官方 SDK server）会把
    // `tools/list` 等后续请求挡到 10s 超时，旧式回退路径因此不可用。通知发送失败只告警
    // （握手主体已成功；通知丢失由服务端对首个请求超时暴露，不在此重复超时语义）。
    this.sendSafely({
      jsonrpc: '2.0',
      method: McpProtocol.NOTIFICATION_INITIALIZED,
    } as RpcNotification);
    return result as McpInitializeResult;
  }

  /** 列举远端工具。 */
  public async listTools(): Promise<readonly McpToolDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_TOOLS_LIST, {})) as {
      tools?: readonly McpToolDescriptor[];
    };
    return result.tools ?? [];
  }

  /** 调用远端工具。 */
  public async callTool(
    name: string,
    args: Record<string, unknown>,
    ctxIsolation?: TaintAttestation,
  ): Promise<McpCallToolResult> {
    log.debug('mcp.call_tool', { name });
    const result = await this.request(McpProtocol.METHOD_TOOLS_CALL, {
      name,
      arguments: args,
      ...(ctxIsolation !== undefined
        ? { _meta: { [McpProtocol.META_CTX_ISOLATION]: ctxIsolation } }
        : {}),
    });
    return this.asCallResult(result);
  }

  /** 列举远端资源。 */
  public async listResources(): Promise<readonly McpResourceDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_RESOURCES_LIST, {})) as {
      resources?: readonly McpResourceDescriptor[];
    };
    return result.resources ?? [];
  }

  /** 读取远端资源（兼容 2026-07-28 的 `{contents:[…]}` 与旧版 `{uri,text}` 形状）。 */
  public async readResource(uri: string): Promise<McpResourceContent> {
    const result = (await this.request(McpProtocol.METHOD_RESOURCES_READ, { uri })) as {
      contents?: readonly { uri?: unknown; mimeType?: unknown; text?: unknown }[];
      uri?: unknown;
      mimeType?: unknown;
      text?: unknown;
    };
    const first = result.contents?.[0];
    if (first !== undefined) {
      return {
        uri: typeof first.uri === 'string' ? first.uri : uri,
        ...(typeof first.mimeType === 'string' ? { mimeType: first.mimeType } : {}),
        text: typeof first.text === 'string' ? first.text : '',
      };
    }
    return {
      uri: typeof result.uri === 'string' ? result.uri : uri,
      ...(typeof result.mimeType === 'string' ? { mimeType: result.mimeType } : {}),
      text: typeof result.text === 'string' ? result.text : '',
    };
  }

  /** 列举远端提示模板。 */
  public async listPrompts(): Promise<readonly McpPromptDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_PROMPTS_LIST, {})) as {
      prompts?: readonly McpPromptDescriptor[];
    };
    return result.prompts ?? [];
  }

  /** 获取远端提示模板。 */
  public async getPrompt(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const result = (await this.request(McpProtocol.METHOD_PROMPTS_GET, {
      name,
      arguments: args,
    })) as {
      messages?: readonly { content?: { text?: string } }[];
    };
    return result.messages?.[0]?.content?.text ?? '';
  }

  /** 心跳检测。 */
  public async ping(): Promise<boolean> {
    try {
      await this.request(McpProtocol.METHOD_PING, {});
      return true;
    } catch {
      return false;
    }
  }

  /** 发送带 id 的请求并等待响应。 */
  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) {
      throw new Error(KernelTexts.get('mcpClient.request.error.1'));
    }
    const requestId = this.nextId;
    this.nextId += 1;
    log.debug('mcp.request', { method, requestId });
    const response = await new Promise<RpcResponse>((resolve, reject) => {
      this.pending.register(
        requestId,
        { resolve, reject },
        {
          ms: this.options.timeoutMs ?? 10000,
          onTimeout: (handlers) => {
            log.warn('mcp.request.timeout', { method, requestId });
            handlers.reject?.(
              Object.assign(
                new Error(KernelTexts.get('mcpClient.response.text.1', { arg0: String(method) })),
                { code: McpProtocol.CODE_TIMEOUT },
              ),
            );
          },
        },
      );
      this.options.transport.send({ jsonrpc: '2.0', id: requestId, method, params });
    });
    if (response.error !== undefined) {
      log.warn('mcp.response.error', {
        method,
        requestId,
        code: response.error.code,
        message: response.error.message,
      });
      // 2026-11-12 审计（M50）：JSON-RPC 应用层错误必须带**机读标记**（code 字段）——
      // 网关据此区分「远端工具报错」（连接健康，不杀进程）与「传输死亡」；文案本地化，
      // 不能当分类锚点。
      throw Object.assign(
        new Error(KernelTexts.get('mcpClient.request.error.2', { arg0: String(response.error.code), arg1: String(response.error.message) })),
        { code: McpProtocol.CODE_JSONRPC_ERROR },
      );
    }
    return response.result;
  }

  /** 处理入站消息（响应按 id 关联；工具列表变化通知触发回调）。
   * @returns 无返回值。
   */
  private handle(message: RpcMessage): void {
    if (jsonRpc.isRequest(message)) {
      // 服务端反向请求（sampling / roots 等）：注入处理器则应答，否则显式回「方法不存在」，
      // 避免对端永久等待（此前直接 return，请求方只能等超时）。
      void this.answerServerRequest(message);
      return;
    }
    if (!('id' in message)) {
      if ((message as { method?: string }).method === McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED) {
        this.toolsChanged?.();
      }
      return;
    }
    const handler = this.pending.take(Number(message.id));
    if (handler !== undefined) {
      handler.resolve(message);
    }
  }

  /**
   * 应答一条服务端反向请求（`sampling/createMessage` / `roots/list` / 兜底）。
   *
   * fail-closed：没有处理器 ⇒ `-32601`；处理器抛错 ⇒ `-32603`（带可读原因）。
   * 两种失败都必须给出**终态响应**——对端不会因为客户端内部出错而停止等待。
   * @param message 服务端请求。
   * @returns 无返回值（响应经传输层发出）。
   */
  private async answerServerRequest(message: RpcRequest): Promise<void> {
    const handlers = this.options.serverRequests;
    const specific =
      message.method === McpProtocol.METHOD_SAMPLING_CREATE_MESSAGE
        ? handlers?.sampling
        : message.method === McpProtocol.METHOD_ROOTS_LIST
          ? handlers?.roots
          : undefined;
    const fallback = handlers?.fallback;
    if (specific === undefined && fallback === undefined) {
      this.sendSafely(
        jsonRpc.errorResponse(
          message.id,
          McpProtocol.ERROR_METHOD_NOT_FOUND,
          KernelTexts.get('mcpClient.answerServerRequest.text.1'),
        ),
      );
      return;
    }
    try {
      const params = message.params ?? {};
      const result =
        specific !== undefined
          ? await specific(params)
          : await fallback!(message.method, params);
      this.sendSafely(jsonRpc.response(message.id, result));
    } catch (error) {
      log.warn('mcp.client.server_request_failed', {
        method: message.method,
        error: ErrorMessage.of(error),
      });
      this.sendSafely(
        jsonRpc.errorResponse(
          message.id,
          McpProtocol.ERROR_INTERNAL,
          KernelTexts.get('mcpClient.answerServerRequest.text.2', { arg0: String(ErrorMessage.of(error)) }),
        ),
      );
    }
  }

  /**
   * 发送响应的安全包装：已关闭或传输层抛错时只告警（事件回调不得打崩进程）。
   * @param message 待发送消息。
   * @returns 无返回值。
   */
  private sendSafely(message: RpcMessage): void {
    if (this.closed) return;
    try {
      this.options.transport.send(message);
    } catch (error) {
      log.warn('mcp.client.send_failed', { error: ErrorMessage.of(error) });
    }
  }

  /**
   * 规整调用结果（缺失 content 视为空成功）。
   *
   * G10/T3（2026-10-03）：内容块走**共用归一化**（{@link McpContentBlocks}）——此前原样透传，而网关
   * 只读 `.text`，于是图片 / 资源链接在这条**手写回退路径**上变成**空段**（与 SDK 适配器那条路径是
   * 同一处静默丢块）；`structuredContent` 此前也被直接丢掉。
   * @param result 远端返回体（未知形状）。
   * @returns 规整后的调用结果。
   */
  private asCallResult(result: unknown): McpCallToolResult {
    const raw = result as { readonly content?: unknown; readonly isError?: unknown } | undefined;
    const structured = (result as { readonly structuredContent?: unknown } | undefined)
      ?.structuredContent;
    return {
      content: McpContentBlocks.normalizeAll(raw?.content),
      isError: raw?.isError === true,
      ...(structured !== undefined ? { structuredContent: structured } : {}),
    };
  }
}
