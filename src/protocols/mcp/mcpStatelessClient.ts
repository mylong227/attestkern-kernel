import type { McpClientPort } from '../../contracts/ports/mcp/mcpClientPort.ts';
import type {
McpCallToolResult,
McpInitializeResult,
McpPromptDescriptor,
McpResourceContent,
McpResourceDescriptor,
McpSkillDescriptor,
McpSubscriptionFilter,
McpToolDescriptor
} from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpTaskRecord } from '../../contracts/ports/mcp/mcpTaskPort.ts';
import type { TaintAttestation } from '../../contracts/ports/security/contextTaint.ts';
import type { RpcMessage,RpcNotification,RpcResponse } from '../../kernel/protocolsSupport.ts';
import { jsonRpc,PendingRequests } from '../../kernel/protocolsSupport.ts';
import { McpMrtrAnswers } from './mcpMrtrAnswers.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpTaskLoop } from './mcpTaskLoop.ts';
import type { McpStatelessClientOptions } from "./mcpStatelessClient/mcpStatelessClientOptions.ts";
import { McpStatelessRequestMeta } from './mcpStatelessRequestMeta.ts';
import {
McpStatelessSubscriptions,
type McpSubscription,
type McpSubscriptionHandlers,
} from './mcpStatelessSubscriptions.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';

export type { McpStatelessClientOptions } from "./mcpStatelessClient/mcpStatelessClientOptions.ts";
export type { McpSubscription,McpSubscriptionHandlers } from './mcpStatelessSubscriptions.ts';

/**
 * MCP 2026-07-28 无状态客户端。
 *
 * 与 `McpClient` 的差别：不发送 `initialize` 握手；每个请求都在 `_meta` 里带协议版本、客户端能力、
 * 客户端信息与 OTel trace 上下文；用 `server/discover` 做版本/能力发现；支持 MRTR（`input_required`
 * → `inputResponses` 重试，原样回传 `requestState`）与 `subscriptions/listen` 长生命周期订阅。
 * 旧 server 仍走 `McpClient`（双栈由连接器按 env 选择，不破坏既有路径）。
 */
export class McpStatelessClient implements McpClientPort {
  /** 请求 id → 等待中的响应处理器（普通请求）。 */
  private readonly pending = new PendingRequests<number, RpcResponse>();
  /** 每请求 `_meta` 构造器（协议版本 / 客户端信息 / 能力 / trace）。 */
  private readonly meta: McpStatelessRequestMeta;
  /** 订阅回路（listen / ack / 通知 / 取消）。 */
  private readonly subscriptions: McpStatelessSubscriptions;
  /** MRTR 输入请求解码与回答收集。 */
  private readonly answers: McpMrtrAnswers;
  /** 下一个 JSON-RPC id（普通请求与订阅共用，保证不重复）。 */
  private nextId = 1;
  /** 是否已关闭（关闭后拒绝新请求）。 */
  private closed = false;

  /**
   * @param options 传输与客户端元信息。
   */
  public constructor(private readonly options: McpStatelessClientOptions) {
    this.meta = new McpStatelessRequestMeta({
      clientName: options.clientName,
      clientVersion: options.clientVersion,
      clientCapabilities: options.clientCapabilities,
      inputHandler: options.inputHandler,
      trace: options.trace,
      tracePropagation: options.tracePropagation,
    });
    this.answers = new McpMrtrAnswers(options.inputHandler);
    this.subscriptions = new McpStatelessSubscriptions(
      options.transport,
      this.meta,
      options.timeoutMs ?? 10_000,
    );
    options.transport.onMessage((message) => this.handle(message));
  }

  /**
   * 关闭客户端并失败所有在途请求/订阅。
   * @param reason 关闭原因。
   * @returns 无返回值。
   */
  public close(reason = `MCP v2 连接已关闭`): void {
    this.closed = true;
    this.pending.failAll(new Error(reason));
    this.subscriptions.failAll(reason);
  }

  /**
   * 通过 `server/discover` 发现协议版本与能力（无 initialize 握手）。
   * @returns 初始化结果。
   */
  public async initialize(): Promise<McpInitializeResult> {
    const discovered = (await this.request(McpProtocol.METHOD_SERVER_DISCOVER, {})) as {
      protocolVersion?: string;
      supportedVersions?: readonly string[];
      capabilities?: McpInitializeResult['capabilities'];
      serverInfo?: McpInitializeResult['serverInfo'];
      resultType?: string;
      _meta?: Record<string, unknown>;
    };
    const supported = discovered.supportedVersions ?? [];
    const metaInfo = discovered._meta?.[McpProtocol.META_SERVER_INFO] as
      McpInitializeResult['serverInfo'] | undefined;
    return {
      protocolVersion:
        discovered.protocolVersion ??
        (supported.includes(McpProtocol.PROTOCOL_VERSION_V2)
          ? McpProtocol.PROTOCOL_VERSION_V2
          : (supported[0] ?? McpProtocol.PROTOCOL_VERSION_V2)),
      capabilities: discovered.capabilities ?? { tools: {}, resources: {}, prompts: {} },
      serverInfo: discovered.serverInfo ?? metaInfo ?? { name: 'unknown', version: 'unknown' },
    };
  }

  /**
   * 列出工具。
   * @returns 工具描述。
   */
  public async listTools(): Promise<readonly McpToolDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_TOOLS_LIST, {})) as {
      tools?: readonly McpToolDescriptor[];
    };
    return result.tools ?? [];
  }

  /**
   * 调用工具（MRTR：`input_required` → 宿主回答 → 带 `inputResponses` + `requestState` 重试）。
   * @param name 工具名。
   * @param args 工具参数。
   * @param ctxIsolation CTA 信封（可选；写入 `_meta.ctxIsolation`）。
   * @returns 调用结果。
   */
  public async callTool(
    name: string,
    args: Record<string, unknown>,
    ctxIsolation?: TaintAttestation,
  ): Promise<McpCallToolResult> {
    const extraMeta =
      ctxIsolation === undefined
        ? undefined
        : { [McpProtocol.META_CTX_ISOLATION]: ctxIsolation };
    let result = (await this.request(
      McpProtocol.METHOD_TOOLS_CALL,
      {
        name,
        arguments: args,
      },
      extraMeta,
    )) as McpCallToolResult & {
      resultType?: string;
      inputRequests?: unknown;
      requestState?: string;
    };
    for (let round = 0; round < 3 && result.resultType === 'input_required'; round += 1) {
      const requests = McpMrtrAnswers.requestsOf(result.inputRequests);
      if (requests.length === 0 && result.requestState === undefined) {
        throw new OmniError(ErrorCode.INVALID_ARGUMENT, 
          'MCP_INPUT_REQUIRED: ' + `resultType=input_required 但没有 inputRequests/requestState`,
        );
      }
      const responses = await this.answers.responsesFor(requests);
      const retry: Record<string, unknown> = {
        name,
        arguments: args,
        ...(responses !== undefined ? { inputResponses: responses } : {}),
        ...(result.requestState !== undefined ? { requestState: result.requestState } : {}),
      };
      result = (await this.request(
        McpProtocol.METHOD_TOOLS_CALL,
        retry,
        extraMeta,
      )) as McpCallToolResult & {
        resultType?: string;
        inputRequests?: unknown;
        requestState?: string;
      };
    }
    if (result.resultType === 'input_required') {
      throw new OmniError(ErrorCode.INVALID_ARGUMENT, 'MCP_INPUT_REQUIRED: ' + `MRTR 重试 3 轮后 server 仍要求输入`);
    }
    if (result.resultType === 'task') {
      return {
        content: [],
        isError: false,
        ...(McpStatelessClient.taskOf(result) !== undefined
          ? { task: McpStatelessClient.taskOf(result) }
          : {}),
      };
    }
    return {
      content: result.content ?? [],
      isError: result.isError === true,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : {}),
    };
  }

  /**
   * 查询异步任务（MCP Tasks）。
   * @param taskId 任务 id。
   * @returns 任务快照；不存在/形状非法为 undefined。
   */
  public async getTask(taskId: string): Promise<McpTaskRecord | undefined> {
    return McpStatelessClient.taskOf(
      await this.request(McpProtocol.METHOD_TASKS_GET, { taskId }),
    );
  }

  /**
   * 回填异步任务输入。
   * @param taskId 任务 id。
   * @param inputResponses 输入回答。
   * @returns 任务快照；不存在/形状非法为 undefined。
   */
  public async updateTask(
    taskId: string,
    inputResponses: unknown,
  ): Promise<McpTaskRecord | undefined> {
    return McpStatelessClient.taskOf(
      await this.request(McpProtocol.METHOD_TASKS_UPDATE, { taskId, inputResponses }),
    );
  }

  /**
   * 取消异步任务。
   * @param taskId 任务 id。
   * @returns 任务快照；不存在/形状非法为 undefined。
   */
  public async cancelTask(taskId: string): Promise<McpTaskRecord | undefined> {
    return McpStatelessClient.taskOf(
      await this.request(McpProtocol.METHOD_TASKS_CANCEL, { taskId }),
    );
  }

  /**
   * 列举技能（MCP Skills）。
   * @returns 技能描述（不含 instructions）。
   */
  public async listSkills(): Promise<readonly McpSkillDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_SKILLS_LIST, {})) as {
      skills?: readonly McpSkillDescriptor[];
    };
    return result.skills ?? [];
  }

  /**
   * 获取技能（含 instructions）。
   * @param name 技能名。
   * @returns 技能；不存在为 undefined。
   */
  public async getSkill(name: string): Promise<McpSkillDescriptor | undefined> {
    return (await this.request(McpProtocol.METHOD_SKILLS_GET, { name })) as
      | McpSkillDescriptor
      | undefined;
  }

  /**
   * 等待异步任务到终态（R4'：McpTaskLoop 单一实现）——`tasks/get` 轮询、
   * `input_required` 时经 `tasks/update` 回填（宿主回答器供 responses）、abort/超限即止。
   * @param taskId 任务 id（来自 `callTool` 返回的 `task.taskId`）。
   * @param options 节奏/上限/取消与 input_required 回答器。
   * @returns 终态任务快照（completed 含 result；failed 含 error）。
   */
  public async waitForTask(
    taskId: string,
    options: {
      readonly maxWaitMs?: number | undefined;
      readonly minPollMs?: number | undefined;
      readonly signal?: AbortSignal | undefined;
      readonly onInputRequired?: (requests: Readonly<Record<string, unknown>>) => Promise<unknown>;
      readonly onPendingRequest?: import('./mcpTaskLoop/mcpTaskLoopOptions.ts').McpTaskLoopOptions['onPendingRequest'];
    } = {},
  ): Promise<McpTaskRecord> {
    return McpTaskLoop.waitForTerminal(
      {
        get: (id) => this.getTask(id),
        update: (id, responses) => this.updateTask(id, responses),
        ...(options.onInputRequired !== undefined
          ? { onInputRequired: options.onInputRequired }
          : {}),
      },
      taskId,
      options,
    );
  }

  private static taskOf(value: unknown): McpTaskRecord | undefined {
    // 唯一调用方传 `result`（JSON-RPC 响应对象，恒为普通对象）⇒ 非对象/空/数组分支不可达，
    // 这里只为类型收口与未来直接调用保留守卫。
    /* v8 ignore next 1 */
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record['taskId'] !== 'string' || record['taskId'] === '') return undefined;
    if (typeof record['status'] !== 'string') return undefined;
    return {
      taskId: record['taskId'],
      status: record['status'] as McpTaskRecord['status'],
      ...(typeof record['statusMessage'] === 'string'
        ? { statusMessage: record['statusMessage'] }
        : {}),
      ...(typeof record['ttlMs'] === 'number' ? { ttlMs: record['ttlMs'] } : {}),
      ...(typeof record['pollIntervalMs'] === 'number'
        ? { pollIntervalMs: record['pollIntervalMs'] }
        : {}),
      ...(record['result'] !== undefined ? { result: record['result'] } : {}),
      ...(typeof record['error'] === 'object' && record['error'] !== null
        ? { error: record['error'] as { code: number; message: string } }
        : {}),
      ...(typeof record['inputRequests'] === 'object' && record['inputRequests'] !== null
        ? { inputRequests: record['inputRequests'] as Readonly<Record<string, unknown>> }
        : {}),
    };
  }

  /**
   * 打开 `subscriptions/listen` 长生命周期订阅。
   * @param filter 订阅的过滤条件。
   * @param handlers 通知/关闭回调（可选）。
   * @returns 已 ack 的订阅句柄（ack 超时/连接关闭时 reject）。
   */
  public async listen(
    filter: McpSubscriptionFilter,
    handlers: McpSubscriptionHandlers = {},
  ): Promise<McpSubscription> {
    if (this.closed) throw new OmniError(ErrorCode.NOT_READY, `MCP v2 客户端已关闭`);
    const id = this.nextId;
    this.nextId += 1;
    return this.subscriptions.open(id, filter, handlers);
  }

  /**
   * 列出资源。
   * @returns 资源描述。
   */
  public async listResources(): Promise<readonly McpResourceDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_RESOURCES_LIST, {})) as {
      resources?: readonly McpResourceDescriptor[];
    };
    return result.resources ?? [];
  }

  /**
   * 读取资源（把规范 `{contents:[…]}` 归一为仓库的 `McpResourceContent`）。
   * @param uri 资源 URI。
   * @returns 资源内容。
   */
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

  /**
   * 列出提示模板。
   * @returns 提示描述。
   */
  public async listPrompts(): Promise<readonly McpPromptDescriptor[]> {
    const result = (await this.request(McpProtocol.METHOD_PROMPTS_LIST, {})) as {
      prompts?: readonly McpPromptDescriptor[];
    };
    return result.prompts ?? [];
  }

  /**
   * 取提示模板并返回首条文本。
   * @param name 提示名。
   * @param args 模板参数。
   * @returns 渲染文本。
   */
  public async getPrompt(name: string, args: Record<string, unknown> = {}): Promise<string> {
    const result = (await this.request(McpProtocol.METHOD_PROMPTS_GET, {
      name,
      arguments: args,
    })) as { messages?: readonly { content?: { text?: string } }[] };
    return result.messages?.[0]?.content?.text ?? '';
  }

  /**
   * 探活（用 `server/discover`）。
   * @returns 可用时为 true。
   */
  public async ping(): Promise<boolean> {
    try {
      await this.request(McpProtocol.METHOD_SERVER_DISCOVER, {});
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 发送 v2 请求：params 自动带 `_meta`（协议版本 + 客户端信息 + 能力 + trace）。
   * @param method 方法名。
   * @param params 业务参数。
   * @returns 响应 result。
   */
  private async request(
    method: string,
    params: Record<string, unknown>,
    extraMeta?: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (this.closed) throw new OmniError(ErrorCode.NOT_READY, `MCP v2 客户端已关闭`);
    const requestId = this.nextId;
    this.nextId += 1;
    const response = await new Promise<RpcResponse>((resolve, reject) => {
      this.pending.register(
        requestId,
        { resolve, reject },
        {
          ms: this.options.timeoutMs ?? 10_000,
          onTimeout: (handlers) => handlers.reject?.(new Error(`MCP v2 请求超时: ${String(method)}`)),
        },
      );
      this.options.transport.send({
        jsonrpc: '2.0',
        id: requestId,
        method,
        params: { ...params, _meta: { ...this.meta.build(), ...(extraMeta ?? {}) } },
      } satisfies RpcMessage);
    });
    if (response.error !== undefined) {
      throw new OmniError(ErrorCode.UNKNOWN, `MCP v2 错误 ${String(response.error.code)}: ${String(response.error.message)}`);
    }
    return response.result;
  }

  /**
   * 处理入站消息（响应按 id 关联；订阅通知按 subscriptionId 关联）。
   * @param message 入站 JSON-RPC 消息。
   * @returns 无返回值。
   */
  private handle(message: RpcMessage): void {
    if (jsonRpc.isRequest(message)) {
      // 2026-11-07 审计 P1-51：服务端反向请求（sampling/roots/elicitation）此前被静默丢弃，
      // 服务端会一直等响应。本客户端不实现反向能力，但必须**明确拒绝**（JSON-RPC -32601），
      // 让对端立即失败而不是悬挂。
      this.options.transport.send(
        jsonRpc.errorResponse(message.id, McpProtocol.ERROR_METHOD_NOT_FOUND, `不支持的客户端方法: ${String(message.method)}`),
      );
      return;
    }
    if (!('id' in message)) {
      this.subscriptions.acceptNotification(message as RpcNotification);
      return;
    }
    const response = message as RpcResponse;
    if (this.subscriptions.acceptResponse(response)) return;
    const handler = this.pending.take(Number(message.id));
    if (handler !== undefined) handler.resolve(response);
  }
}
