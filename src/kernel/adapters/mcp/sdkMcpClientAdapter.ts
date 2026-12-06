/**
 * 官方 SDK MCP 客户端适配器（真实实现）：用 @modelcontextprotocol/server + @modelcontextprotocol/client 的 `Client`
 * 实现 {@link McpClientPort}。
 *
 * ## 为什么迁（2026-10-02 客户端方向扩展准入）
 *
 * 手写 `src/protocols/mcp/*` 客户端停留在 2025-06-18 握手式协议：与按新版协议协商的服务器互通时
 * 只能靠服务器向下兼容，且完全不支持 Streamable HTTP/SSE 远端连接。
 * 官方 SDK 的协议协商（最新版 + 五版本向后兼容）、长任务、重连语义即生态标准，
 * 自研追平的边际成本不可接受（allowlist @modelcontextprotocol/server + @modelcontextprotocol/client 条目 ②）。
 *
 * ## 铁律合规
 *
 *  - 本文件位于 src/kernel/adapters/mcp/**，第三方只在此出现；对外仅暴露 McpClientPort。
 *  - 手写 `McpClient`（src/mcp）完整保留为回退路径（偏好连接器在 SDK 失败时回落）。
 *  - SDK 返回形状经 `unknown` 收窄映射为本仓端口类型，**不把 SDK 类型泄漏给调用方**；
 *    `any` 全程禁用。
 */
import type {
Implementation,
ServerCapabilities,
Transport,
} from '@modelcontextprotocol/client';
import { Client } from '@modelcontextprotocol/client';
import type { McpClientPort } from '../../../contracts/ports/mcp/mcpClientPort.ts';
import type {
McpCallToolResult,
McpContentBlock,
McpInitializeResult,
McpInputSchema,
McpPromptDescriptor,
McpResourceContent,
McpResourceDescriptor,
McpToolDescriptor,
} from '../../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { TaintAttestation } from '../../../contracts/ports/security/contextTaint.ts';
import { McpContentBlocks } from '../../../protocols/mcp/mcpContentBlocks.ts';
import { McpProtocol } from '../../../protocols/mcp/mcpProtocol.ts';
import { CtaRequestContext } from '../../security/ctaRequestContext.ts';
import { ErrorMessage } from '../../util/errorMessage.ts';
import { log } from '../../util/logger.ts';
import type { SdkMcpClientOptions } from "./sdkMcpClientAdapter/sdkMcpClientOptions.ts";
import { ErrorCode, OmniError } from '../../../contracts/errors/omniError.ts';
export type { SdkMcpClientOptions } from "./sdkMcpClientAdapter/sdkMcpClientOptions.ts";

/**
 * 官方 SDK MCP 客户端适配器：连接单个外部 MCP 服务器（stdio 或远端传输由调用方注入）。
 */
export class SdkMcpClientAdapter implements McpClientPort {
  /** SDK 客户端实例。 */
  private readonly client: Client;
  /** 请求超时（毫秒）；undefined 交由 SDK 缺省。 */
  private readonly timeoutMs: number | undefined;
  /** 握手结果（connect 成功后可读；未握手为 undefined）。 */
  private handshake: McpInitializeResult | undefined;
  /** 是否已关闭（关闭后拒绝新请求）。 */
  private closed = false;

  private constructor(client: Client, options: SdkMcpClientOptions) {
    this.client = client;
    this.timeoutMs = options.timeoutMs;
    const serverInfo = client.getServerVersion();
    const capabilities = client.getServerCapabilities();
    const version = client.getNegotiatedProtocolVersion();
    this.handshake = {
      protocolVersion: version ?? '',
      capabilities: SdkMcpClientAdapter.capabilitiesOf(capabilities),
      serverInfo: SdkMcpClientAdapter.serverInfoOf(serverInfo),
    };
    // 2026-11-12 审计 P2（M50）：接通 `notifications/tools/list_changed`——旧实现不实现
    // onToolsChanged，SDK 路径（生产首选连接器）的工具注册表静默过期，而旧式手写客户端
    // 有此通知。两个实现一份端口必须同语义（漂移收敛）。
    client.setNotificationHandler(
      SdkMcpClientAdapter.TOOLS_LIST_CHANGED,
      () => {
        this.toolsChanged?.();
        return Promise.resolve();
      },
    );
  }

  /** 通知名：服务端工具列表变化（SDK 常量缺省时用字面量兜底）。 */
  private static readonly TOOLS_LIST_CHANGED = 'notifications/tools/list_changed';

  /** SDK 错误码：请求超时（连接健康，工具慢——2026-11-13 二轮审查 P1 重打标记的依据）。 */
  private static readonly SDK_REQUEST_TIMEOUT = 'REQUEST_TIMEOUT';
  /** SDK 错误码：未连接（启动失败/传输断开——同样不判传输死亡以外的语义）。 */
  private static readonly SDK_NOT_CONNECTED = 'NOT_CONNECTED';
  /** SDK 错误码：连接关闭（真正的传输死亡，保守分类触发重连）。 */
  private static readonly SDK_CONNECTION_CLOSED = 'CONNECTION_CLOSED';

  /** 工具列表变化监听（`onToolsChanged` 注册；通知到达时触发）。 */
  private toolsChanged: (() => void) | undefined;

  /**
   * 建立连接：创建 SDK 客户端 → 挂传输 → 完成协议协商。
   *
   * v2 起协议协商由 SDK 的 `versionNegotiation: { mode: 'auto' }` 托管：
   * 先探 `server/discover`，现代服务器走 2026-07-28 无状态语义，旧服务器回落
   * legacy `initialize`——不再由本适配器旁路记录版本。
   *
   * @param transport SDK 传输（stdio / Streamable HTTP / SSE 由连接器决定）。
   * @param options 客户端选项。
   * @returns 已握手的客户端适配器。
   */
  public static async connect(
    transport: Transport,
    options: SdkMcpClientOptions,
  ): Promise<SdkMcpClientAdapter> {
    const client = new Client(
      { name: options.clientName, version: options.clientVersion },
      { capabilities: {}, versionNegotiation: { mode: 'auto' } },
    );
    await client.connect(transport);
    return new SdkMcpClientAdapter(client, options);
  }

  /**
   * 握手结果（connect 内已完成，此处直接返回缓存）。
   *
   * @returns initialize 结果。
   */
  public async initialize(): Promise<McpInitializeResult> {
    // 私有构造器在握手成功后才产出实例（handshake 必已赋值）；该 throw 是防御性出口。
    /* v8 ignore next 3 */
    if (this.handshake === undefined) {
      throw new OmniError(ErrorCode.NOT_READY, `SDK MCP 客户端尚未握手`);
    }
    return this.handshake;
  }

  /**
   * 列举远端工具。
   *
   * @returns 工具描述列表（缺失字段按协议缺省收敛，绝不向调用方漏 undefined 形状）。
   */
  public async listTools(): Promise<readonly McpToolDescriptor[]> {
    const result = (await this.request(() =>
      this.client.listTools(undefined, this.requestOptions()),
    )) as {
      readonly tools?: readonly unknown[];
    };
    const tools = result.tools ?? [];
    return tools.map((entry) => SdkMcpClientAdapter.toolOf(entry));
  }

  /**
   * 调用远端工具。
   *
   * @param name 远端工具名。
   * @param args 工具实参。
   * @param ctxIsolation CTA 信封（可选；写入 `_meta.ctxIsolation`）。
   * @returns 调用结果（isError=true 表示远端工具自身报告失败）。
   */
  public async callTool(
    name: string,
    args: Record<string, unknown>,
    ctxIsolation?: TaintAttestation,
  ): Promise<McpCallToolResult> {
    const result = (await CtaRequestContext.run(ctxIsolation, () =>
      this.request(() =>
        this.client.callTool(
          {
            name,
            arguments: args,
            ...(ctxIsolation !== undefined
              ? { _meta: { [McpProtocol.META_CTX_ISOLATION]: ctxIsolation } }
              : {}),
          },
          this.requestOptions(),
        ),
      ),
    )) as { readonly content?: readonly unknown[]; readonly isError?: unknown };
    const content = (result.content ?? []).map((entry) => SdkMcpClientAdapter.contentOf(entry));
    const structured = (result as { readonly structuredContent?: unknown }).structuredContent;
    return {
      content,
      isError: result.isError === true,
      // G10/T3：结构化输出此前被**直接丢弃**；现在原样透出，由网关渲染进工具结果文本。
      ...(structured !== undefined ? { structuredContent: structured } : {}),
    };
  }

  /**
   * 列举远端资源。
   *
   * @returns 资源描述列表。
   */
  public async listResources(): Promise<readonly McpResourceDescriptor[]> {
    const result = (await this.request(() =>
      this.client.listResources(undefined, this.requestOptions()),
    )) as { readonly resources?: readonly unknown[] };
    return (result.resources ?? []).map((entry) => SdkMcpClientAdapter.resourceOf(entry));
  }

  /**
   * 读取远端资源（SDK 返回 contents 数组，本端口收敛为首条内容）。
   *
   * @param uri 资源 URI。
   * @returns 资源内容（contents 为空时 text 为空串、uri 原样带回）。
   */
  public async readResource(uri: string): Promise<McpResourceContent> {
    const result = (await this.request(() =>
      this.client.readResource({ uri }, this.requestOptions()),
    )) as { readonly contents?: readonly unknown[] };
    const first = result.contents?.[0];
    if (first === undefined) {
      return { uri, text: '' };
    }
    const record = first as { readonly uri?: unknown; readonly mimeType?: unknown };
    return {
      uri: typeof record.uri === 'string' ? record.uri : uri,
      ...(typeof record.mimeType === 'string' ? { mimeType: record.mimeType } : {}),
      text: SdkMcpClientAdapter.contentOf(first).text,
    };
  }

  /**
   * 列举远端提示模板。
   *
   * @returns 提示模板描述列表。
   */
  public async listPrompts(): Promise<readonly McpPromptDescriptor[]> {
    const result = (await this.request(() =>
      this.client.listPrompts(undefined, this.requestOptions()),
    )) as { readonly prompts?: readonly unknown[] };
    // 第三方契约边界：SDK 的 listPrompts 恒带 prompts 字段；`?? []` 只兜 SDK 版本漂移。
    /* v8 ignore next 1 */
    return (result.prompts ?? []).map((entry) => SdkMcpClientAdapter.promptOf(entry));
  }

  /**
   * 获取远端提示模板（取首条消息的文本）。
   *
   * @param name 模板名。
   * @param args 模板实参。
   * @returns 文本内容（缺失为空串）。
   */
  public async getPrompt(name: string, args: Record<string, unknown> = {}): Promise<string> {
    // SDK 的 prompt arguments 契约是 string → string；非字符串值按协议丢弃（不静默转型）。
    const stringArgs: Record<string, string> = {};
    for (const [key, value] of Object.entries(args)) {
      if (typeof value === 'string') {
        stringArgs[key] = value;
      }
    }
    const result = (await this.request(() =>
      this.client.getPrompt({ name, arguments: stringArgs }, this.requestOptions()),
    )) as { readonly messages?: readonly unknown[] };
    const first = result.messages?.[0];
    if (first === undefined) {
      return '';
    }
    const content = (first as { readonly content?: unknown }).content;
    if (typeof content !== 'object' || content === null) {
      return '';
    }
    return SdkMcpClientAdapter.contentOf(content).text;
  }

  /**
   * 心跳检测。
   *
   * @returns 服务端可响应为 true（任何失败一律收敛为 false，不抛错）。
   */
  public async ping(): Promise<boolean> {
    try {
      await this.client.ping(this.requestOptions());
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 订阅工具列表变化（{@inheritdoc McpClientPort.onToolsChanged}）。
   *
   * 2026-11-12 审计（M50）：与手写客户端同语义——`notifications/tools/list_changed`
   * 到达时触发唯一监听（重复注册以最后一次为准）。
   * @param listener 变化回调。
   * @returns 无返回值。
   */
  public onToolsChanged(listener: () => void): void {
    this.toolsChanged = listener;
  }

  /**
   * 关闭连接（幂等；SDK close 返回 Promise，此处按端口契约同步收尾）。
   *
   * @param reason 拒绝原因（保留参数语义与手写实现对齐；SDK 不需要显式 reason）。
   * @returns 无返回值。
   */
  public close(reason = `MCP 连接已关闭`): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    void this.client.close().catch(() => log.debug('mcp.sdk.close', { reason }));
  }

  /**
   * 统一请求封装：超时注入 + 收口错误。
   *
   * @param call SDK 调用。
   * @returns SDK 原始结果。
   */
  private async request<T>(call: () => Promise<T>): Promise<T> {
    if (this.closed) {
      throw new OmniError(ErrorCode.NOT_READY, `MCP 客户端已关闭`);
    }
    try {
      return await call();
    } catch (error) {
      // 2026-11-13 二轮审查 P1（M50 闭环）：SDK 错误必须在**适配器边界**重打机读标记
      // ——SDK 2.4 的超时 reject 是 `SdkError("REQUEST_TIMEOUT")`（code 为字符串，与本仓
      // 两个常量都不匹配），网关的分类会把它当传输死亡杀子进程：长超时工具每次都被掐断，
      // 正是 M50 声称修掉的病理。此处按 SDK 错误码转译为本仓机读标记。
      const code = (error as { code?: unknown }).code;
      if (
        code === SdkMcpClientAdapter.SDK_REQUEST_TIMEOUT ||
        code === SdkMcpClientAdapter.SDK_NOT_CONNECTED
      ) {
        throw Object.assign(new Error(ErrorMessage.of(error)), { code: McpProtocol.CODE_TIMEOUT });
      }
      if (code === SdkMcpClientAdapter.SDK_CONNECTION_CLOSED) {
        // 真正的连接死亡：保持无标记（网关保守分类为传输失败，触发重连）。
        throw error;
      }
      throw error;
    }
  }

  /**
   * 构造 SDK RequestOptions（超时）。
   *
   * @returns 请求选项；未配置超时为 undefined。
   */
  private requestOptions(): { readonly timeout: number } | undefined {
    return this.timeoutMs === undefined ? undefined : { timeout: this.timeoutMs };
  }

  /**
   * SDK ServerCapabilities → 本仓能力声明（未声明的字段一律收口为缺失）。
   *
   * @param capabilities SDK 能力（可能为 undefined）。
   * @returns 本仓能力声明。
   */
  private static capabilitiesOf(capabilities: ServerCapabilities | undefined): {
    tools?: Record<string, never>;
    resources?: Record<string, never>;
    prompts?: Record<string, never>;
  } {
    const result: {
      tools?: Record<string, never>;
      resources?: Record<string, never>;
      prompts?: Record<string, never>;
    } = {};
    if (capabilities?.tools !== undefined) {
      result.tools = {};
    }
    if (capabilities?.resources !== undefined) {
      result.resources = {};
    }
    if (capabilities?.prompts !== undefined) {
      result.prompts = {};
    }
    return result;
  }

  /**
   * SDK Implementation → 本仓 serverInfo。
   *
   * @param implementation SDK 服务端信息（可能为 undefined）。
   * @returns 本仓 serverInfo（缺失字段收敛为空串）。
   */
  private static serverInfoOf(implementation: Implementation | undefined): {
    readonly name: string;
    readonly version: string;
  } {
    return {
      name: typeof implementation?.name === 'string' ? implementation.name : '',
      version: typeof implementation?.version === 'string' ? implementation.version : '',
    };
  }

  /**
   * 归一 `inputSchema.required`：只保留非空字符串并去重。
   *
   * 2026-11-07 审计 P2：此前直接 `as readonly string[]` 强转——server 发 `[123, null]`
   * 会把非字符串塞进工具描述，下游按字段名查参时行为不可预期（且违反「外部 JSON 不裸解引用」）。
   * @param value 原始 required（任意形状）。
   * @returns 合法字段名列表；原值不是数组时为 undefined（不写该键）。
   */
  private static requiredOf(value: unknown): readonly string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const names = new Set<string>();
    for (const entry of value) {
      if (typeof entry === 'string' && entry !== '') names.add(entry);
    }
    return [...names];
  }

  /**
   * SDK 工具描述 → 本仓工具描述（缺失 description 收敛为空串）。
   *
   * @param entry SDK 工具描述（未知形状）。
   * @returns 本仓工具描述。
   */
  private static toolOf(entry: unknown): McpToolDescriptor {
    const record = entry as {
      readonly name?: unknown;
      readonly description?: unknown;
      readonly inputSchema?: unknown;
    };
    const schema = record.inputSchema as
      | {
          readonly type?: unknown;
          readonly properties?: unknown;
          readonly required?: unknown;
        }
      | undefined;
    const inputSchema: McpInputSchema = {
      type: 'object',
      properties:
        typeof schema?.properties === 'object' && schema.properties !== null
          ? (schema.properties as Record<string, unknown>)
          : {},
      ...(SdkMcpClientAdapter.requiredOf(schema?.required) === undefined
        ? {}
        : { required: SdkMcpClientAdapter.requiredOf(schema?.required) as readonly string[] }),
    };
    return {
      name: typeof record.name === 'string' ? record.name : '',
      description: typeof record.description === 'string' ? record.description : '',
      inputSchema,
    };
  }

  /**
   * SDK 资源描述 → 本仓资源描述。
   *
   * @param entry SDK 资源描述（未知形状）。
   * @returns 本仓资源描述。
   */
  private static resourceOf(entry: unknown): McpResourceDescriptor {
    const record = entry as {
      readonly uri?: unknown;
      readonly name?: unknown;
      readonly description?: unknown;
      readonly mimeType?: unknown;
    };
    return {
      uri: typeof record.uri === 'string' ? record.uri : '',
      name: typeof record.name === 'string' ? record.name : '',
      ...(typeof record.description === 'string' ? { description: record.description } : {}),
      ...(typeof record.mimeType === 'string' ? { mimeType: record.mimeType } : {}),
    };
  }

  /**
   * SDK 提示模板描述 → 本仓提示模板描述。
   *
   * @param entry SDK 提示模板描述（未知形状）。
   * @returns 本仓提示模板描述。
   */
  private static promptOf(entry: unknown): McpPromptDescriptor {
    const record = entry as {
      readonly name?: unknown;
      readonly description?: unknown;
      readonly arguments?: readonly unknown[];
    };
    return {
      name: typeof record.name === 'string' ? record.name : '',
      ...(typeof record.description === 'string' ? { description: record.description } : {}),
      arguments: (record.arguments ?? []).map((argument) => {
        const item = argument as {
          readonly name?: unknown;
          readonly description?: unknown;
          readonly required?: unknown;
        };
        return {
          name: typeof item.name === 'string' ? item.name : '',
          ...(typeof item.description === 'string' ? { description: item.description } : {}),
          required: item.required === true,
        };
      }),
    };
  }

  /**
   * SDK 内容块 → 本仓内容块：委托给**共用归一化**（{@link McpContentBlocks}）。
   *
   * 为什么不在本类里自己映射（G10/T3，2026-10-03 第十五轮）：本仓有**两个** MCP 客户端实现
   * （本适配器 + 手写回退 `src/protocols/mcp/mcpClient`），而"非文本块怎么转述"此前在两处**各写一半**——
   * 适配器把非文本块塌成空文本、手写实现原样透传（网关只读 `.text` ⇒ 结果里同样是空段）。
   * 两份映射一旦漂移，同一条远端响应会在两条路径下给出不同文本且不报错，故收成一份。
   * @param entry SDK 内容块（未知形状）。
   * @returns 本仓内容块（文本或保真转述）。
   */
  private static contentOf(entry: unknown): McpContentBlock {
    return McpContentBlocks.normalize(entry);
  }
}
