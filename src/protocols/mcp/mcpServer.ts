import type { McpCacheableResult, McpServerInfo } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpServerOptions } from '../../contracts/ports/mcp/mcpServerOptions.ts';
import type { RpcMessage, RpcNotification, RpcRequest, RpcResponse } from '../../contracts/server/jsonRpc.ts';
import { jsonRpc } from '../../contracts/server/jsonRpc.ts';
import { McpCachePolicy } from './mcpCachePolicy.ts';
import { McpError } from './mcpError.ts';
import { McpMethodService } from './mcpMethodService.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { McpRequestContext, type ParsedMcpRequestContext } from './mcpRequestContext.ts';
import { McpSecretGuard } from './mcpSecretGuard.ts';
import type { McpErrorPayload } from "./mcpServer/mcpErrorPayload.ts";
import type { InflightCall } from "./mcpServer/inflightCall.ts";
import type { McpSubscriptionEvent } from './mcpSubscriptionHub.ts';
import { McpSubscriptionService } from './mcpSubscriptionService.ts';
import { McpTraceContext } from './mcpTraceContext.ts';

import type { McpDecorationDeps } from "./mcpServer/mcpDecorationDeps.ts";

/**
 * @beta
 * MCP 服务端：把 AttestKernel 工具集暴露给任意 MCP 客户端。

/**
 * @beta
 * MCP 服务端：把 AttestKernel 工具集暴露给任意 MCP 客户端。
 *
 * 2026-07-28 无状态实现：
 *  - 每个请求的 `_meta` 携带协议版本 / 客户端能力 / 客户端信息，服务端逐请求校验版本；
 *  - 每个结果带 `resultType` 与 `_meta.serverInfo`；可缓存方法带 `ttlMs`/`cacheScope`；
 *  - `server/discover`、`subscriptions/listen`（长生命周期流）、MRTR `input_required`；
 *  - `extensions` 能力协商位；OTel trace 上下文在 `_meta` 中传播。
 *
 * 没有 `_meta` 或版本不匹配的请求明确拒绝，不再兼容旧握手。
 *
 * 本类只保留「消息入口 + `_meta` 解析 + 结果/错误装饰」这一层薄壳：
 *  - 订阅生命周期与通知发布 → {@link McpSubscriptionService}；
 *  - MRTR 裁决与 `requestState` 编解码 → {@link McpInputRequiredService}（由方法服务持有）；
 *  - 方法注册与业务处理器 → {@link McpMethodService}。
 */
export class McpServer {
  /** 对外上报的服务端信息。 */
  private readonly serverInfo: McpServerInfo;
  /** 可缓存结果策略。 */
  private readonly cache: McpCachePolicy;
  /** 请求方法表与业务处理器。 */
  private readonly methods: McpMethodService;
  /** 订阅服务（listen / publish / 关闭）。 */
  private readonly subscriptions: McpSubscriptionService;
  /** 在途 `tools/call`（requestId → 归属 + 取消手段；结束即摘除）。 */
  private readonly inflight = new Map<string, InflightCall>();

  /**
   * @param options 传输、工具集、门禁、资源/提示后端、缓存与 MRTR live handler。
   */
  public constructor(private readonly options: McpServerOptions) {
    this.serverInfo = options.serverInfo ?? { name: 'attestkern', version: '0.1.0' };
    this.cache = new McpCachePolicy(options.cache);
    this.subscriptions = new McpSubscriptionService(
      options.transport,
      options.maxSubscriptions ?? 64,
    );
    this.methods = new McpMethodService(options, this.serverInfo, this.cache);
    options.transport.onMessage((message) => void this.handle(message));
  }

  /**
   * 处理入站消息：请求走分发，通知只处理 `notifications/cancelled`。
   * @param message 入站 JSON-RPC 消息。
   * @returns 无返回值。
   */
  public async handle(message: RpcMessage, stream?: Pick<McpServerOptions['context'], 'signal' | 'reportProgress'>): Promise<void> {
    if (jsonRpc.isRequest(message)) {
      await this.handleRequest(message, stream);
      return;
    }
    if (jsonRpc.isCall(message)) {
      this.handleNotification(message as RpcNotification);
    }
  }

  /**
   * 优雅关闭全部订阅与在途调用（先发完成响应再关流）。幂等。
   *
   * 在途 `tools/call` 一并标记取消后中止：停机后不再向已关闭的传输回包。
   * @returns 无返回值。
   */
  public close(): void {
    for (const entry of this.inflight.values()) {
      entry.cancelled = true;
      entry.controller.abort();
    }
    this.inflight.clear();
    this.subscriptions.closeAll();
  }

  /**
   * 发布「工具列表变化」到匹配的订阅。
   * @returns 实际发送的通知条数。
   */
  public notifyToolsChanged(): number {
    return this.publish({ kind: 'toolsListChanged' });
  }

  /**
   * 发布「提示模板列表变化」到匹配的订阅。
   * @returns 实际发送的通知条数。
   */
  public notifyPromptsChanged(): number {
    return this.publish({ kind: 'promptsListChanged' });
  }

  /**
   * 发布「资源列表变化」到匹配的订阅。
   * @returns 实际发送的通知条数。
   */
  public notifyResourcesChanged(): number {
    return this.publish({ kind: 'resourcesListChanged' });
  }

  /**
   * 发布「某个资源更新」到订阅了该 URI 的订阅。
   * @param uri 资源 URI。
   * @returns 实际发送的通知条数。
   */
  public notifyResourceUpdated(uri: string): number {
    return this.publish({ kind: 'resourceUpdated', uri });
  }

  /**
   * 发布订阅事件（薄委托给订阅服务）。
   * @param event 事件。
   * @returns 实际发送的通知条数。
   */
  private publish(event: McpSubscriptionEvent): number {
    return this.subscriptions.publish(event);
  }

  /**
   * 列举工具（薄委托）。
   *
   * 保持 public 的原因：既有判据 `tests/unit/toolExposureRetrieval.test.ts` 直接调用
   * `server.listTools()`（拆分前它是同名的私有方法，运行时同样可达）；此处以薄委托保留该
   * 测试缝，工具排序/映射仍由 {@link McpMethodService} 实现。
   * @returns `{tools}`（按名字升序）。
   */
  public listTools(): unknown {
    return this.methods.listTools();
  }

  /**
   * 处理请求：解析 `_meta` → 在 trace 上下文中分发 → 装饰结果/错误。
   * @param request 请求。
   * @returns 无返回值。
   */
  private async handleRequest(request: RpcRequest, stream?: Pick<McpServerOptions['context'], 'signal' | 'reportProgress'>): Promise<void> {
    let context: ParsedMcpRequestContext;
    try {
      context = { ...McpRequestContext.parse(request.params ?? {}), signal: stream?.signal, reportProgress: stream?.reportProgress };
    } catch (error) {
      this.replyError(request, error);
      return;
    }
    const traceId =
      context.trace === undefined ? undefined : McpTraceContext.traceIdOf(context.trace);
    await this.options.host.log.withTrace(traceId, () => this.dispatchAndReply(request, context));
  }

  /**
   * 分发给业务处理器并回复（`subscriptions/listen` 不回复；被取消的 `tools/call` 也不回复）。
   * @param request 请求。
   * @param context 请求上下文。
   * @returns 无返回值。
   */
  private async dispatchAndReply(
    request: RpcRequest,
    context: ParsedMcpRequestContext,
  ): Promise<void> {
    // 在途 tools/call 登记：请求级信号由 `notifications/cancelled` 触发（p25-4）。
    const inflight =
      request.method === McpProtocol.METHOD_TOOLS_CALL ? this.beginCall(request.id, context) : undefined;
    const callContext = inflight === undefined ? context : {
      ...context, signal: context.signal
        ? AbortSignal.any([context.signal, inflight.controller.signal]) : inflight.controller.signal,
    };
    try {
      if (request.method === McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN) {
        this.subscriptions.listen(request.params ?? {}, callContext, request.id);
        return;
      }
      const result = await this.methods.dispatch(request.method, request.params ?? {}, callContext);
      // 取消语义：被取消的请求不得再回包（否则客户端会把一个已放弃的调用当成有效结果）。
      if (inflight?.cancelled === true) return;
      this.options.transport.send(
        jsonRpc.response(
          request.id,
          McpServer.decorateResult(request.method, result, callContext, {
            cache: this.cache,
            serverInfo: this.serverInfo,
            tracePropagation: this.options.tracePropagation !== false,
          }),
        ),
      );
    } catch (error) {
      if (inflight?.cancelled === true) return;
      this.replyError(request, error);
    } finally {
      // 只摘除本次登记的条目：同 id 的新调用（协议未定义并发同 id）不得被前一次的收尾误删。
      if (inflight !== undefined && this.inflight.get(McpServer.callKeyOf(request.id)) === inflight) {
        this.inflight.delete(McpServer.callKeyOf(request.id));
      }
    }
  }

  /**
   * 登记一条在途 `tools/call`。
   * @param requestId 请求 id。
   * @param context 请求上下文（取归属签名）。
   * @returns 在途登记（调用方负责在结束时摘除）。
   */
  private beginCall(requestId: string | number, context: ParsedMcpRequestContext): InflightCall {
    const entry: InflightCall = {
      owner: McpServer.signatureOf(context.clientInfo),
      controller: new AbortController(),
      cancelled: false,
    };
    this.inflight.set(McpServer.callKeyOf(requestId), entry);
    return entry;
  }

  /**
   * 按 requestId 取消一条在途 `tools/call`（归属校验通过才生效）。
   *
   * 2026-12-12 CR5/p25-4：旧实现只把 `notifications/cancelled` 路由到订阅，在途工具调用
   * 结构上不可取消（长工具跑满、断连不回收），且订阅取消无归属校验（同端点内多客户端互相
   * 干扰，且不留痕）。现在两条取消走同一入口，都要求归属一致，并留一条审计日志。
   * @param requestId 取消请求里的目标 id（未知形状忽略）。
   * @param owner 取消请求方的归属签名。
   * @returns 无返回值。
   */
  private cancelInflight(requestId: unknown, owner: string): void {
    if (typeof requestId !== 'number' && typeof requestId !== 'string') return;
    const entry = this.inflight.get(McpServer.callKeyOf(requestId));
    if (entry === undefined) return;
    if (entry.owner !== owner) {
      this.options.host.log.warn('mcp.request.cancel_foreign', { requestId: String(requestId) });
      return;
    }
    entry.cancelled = true;
    entry.controller.abort();
    this.options.host.log.info('mcp.request.cancelled', { requestId: String(requestId) });
  }

  /**
   * 客户端归属签名（`name@version`；未自述为空串）。
   * @param info `_meta.clientInfo`。
   * @returns 签名。
   */
  private static signatureOf(info: { readonly name: string; readonly version: string } | undefined): string {
    return info === undefined ? '' : `${info.name}@${info.version}`;
  }

  /**
   * 从取消通知的 `_meta` 取归属签名（缺 `_meta` / 非对象 ⇒ 空串 = 匿名客户端）。
   * @param meta 通知参数里的 `_meta`。
   * @returns 签名。
   */
  private static signatureOfMeta(meta: unknown): string {
    if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return '';
    const info = (meta as Record<string, unknown>)[McpProtocol.META_CLIENT_INFO];
    if (typeof info !== 'object' || info === null) return '';
    const name = (info as Record<string, unknown>)['name'];
    const version = (info as Record<string, unknown>)['version'];
    return typeof name === 'string' && typeof version === 'string'
      ? McpServer.signatureOf({ name, version })
      : '';
  }

  /**
   * 在途调用 Map 键（数字 id 与字符串 id 不混淆）。
   * @param id 请求 id。
   * @returns Map 键。
   */
  private static callKeyOf(id: string | number): string {
    return `${typeof id}:${String(id)}`;
  }

  /**
   * 处理通知：只认 `notifications/cancelled`（关订阅 + 取消在途工具调用）。
   * @param message 通知。
   * @returns 无返回值。
   */
  private handleNotification(message: RpcNotification): void {
    if (message.method !== McpProtocol.NOTIFICATION_CANCELLED) return;
    const params = message.params ?? {};
    const owner = McpServer.signatureOfMeta(params['_meta']);
    this.subscriptions.cancel(params['requestId'], owner);
    this.cancelInflight(params['requestId'], owner);
  }

  /**
   * 回复错误（错误消息先脱敏）。
   * @param request 请求。
   * @param error 异常。
   * @returns 无返回值。
   */
  private replyError(request: RpcRequest, error: unknown): void {
    const payload = McpServer.errorPayloadOf(error);
    const response: RpcResponse = {
      jsonrpc: '2.0',
      id: request.id,
      error: {
        code: payload.code,
        message: payload.message,
        ...(payload.data !== undefined ? { data: payload.data } : {}),
      },
    };
    this.options.host.log.warn('mcp.request.failed', { method: request.method, code: payload.code });
    this.options.transport.send(response);
  }

  /**
   * 结果装饰：`resultType` + `_meta.serverInfo` + 缓存字段 + trace 子 span。
   * @param method 方法名。
   * @param result 处理器结果。
   * @param context 请求上下文。
   * @param deps 装饰依赖。
   * @returns 装饰后的结果。
   */
  private static decorateResult(
    method: string,
    result: unknown,
    context: ParsedMcpRequestContext,
    deps: McpDecorationDeps,
  ): unknown {
    // 结构不可达：`McpMethodService.dispatch` 的全部注册处理器都返回对象（initialize/discover/
    // 列表/tools/call/tasks/*），未知方法在 dispatch 内即抛 -32601；此处非对象臂只承担
    // unknown → 对象的类型收窄，没有可达来源。
    /* v8 ignore next 1 */
    if (typeof result !== 'object' || result === null || Array.isArray(result)) return result;
    const record: Record<string, unknown> = { ...(result as Record<string, unknown>) };
    if (record['resultType'] === undefined) record['resultType'] = 'complete';
    if (record['resultType'] === 'complete' && deps.cache.isCacheable(method)) {
      const fields: McpCacheableResult = deps.cache.fieldsFor(method);
      if (record['ttlMs'] === undefined) record['ttlMs'] = fields.ttlMs;
      if (record['cacheScope'] === undefined) record['cacheScope'] = fields.cacheScope;
    }
    const meta =
      typeof record['_meta'] === 'object' && record['_meta'] !== null
        ? { ...(record['_meta'] as Record<string, unknown>) }
        : {};
    meta[McpProtocol.META_SERVER_INFO] = deps.serverInfo;
    const carrier = deps.tracePropagation ? context.trace : undefined;
    const trace = carrier === undefined ? undefined : McpTraceContext.child(carrier);
    record['_meta'] = trace === undefined ? meta : McpTraceContext.inject(meta, trace);
    return record;
  }

  /**
   * 异常 → 错误载荷（`McpError` 保留码/data；其余收敛为 `-32603` 内部错误）。
   *
   * 2026-11-11 审计 P1：非 `McpError` 的内部故障（工具执行抛错 / 门禁抛错 / 任务端口
   * 抛错）此前统一报 `-32602 Invalid params`——客户端会把「服务端坏了」读成「我传参
   * 错了」并反复修正重试，错误码的可编程语义被破坏。`-32602` 只保留给真正的参数
   * 形状/缺失校验（各 handler 自己抛带码 `McpError`）。
   *
   * @param error 异常。
   * @returns 错误载荷。
   */
  private static errorPayloadOf(error: unknown): McpErrorPayload {
    if (error instanceof McpError) {
      return {
        code: error.code,
        message: McpSecretGuard.redact(error.message),
        ...(error.data !== undefined ? { data: error.data } : {}),
      };
    }
    return {
      code: McpProtocol.ERROR_INTERNAL,
      message: McpSecretGuard.redact(McpServer.messageOf(error)),
    };
  }

  /** 提取错误信息。
   * @param error 任意抛出值。
   * @returns 人类可读信息。
   */
  private static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}

// `McpServerOptions` / `ResourcePort` / `PromptPort` 的契约已外迁至 `ports/mcp/mcpServerOptions.ts`，
// 此处仅再导出以维持既有公共 API 面（`index.ts`、`mcpServeRunner.ts`、`mcp.test.ts` 等调用点零改动）。
export type { McpServerOptions,PromptPort,ResourcePort } from '../../contracts/ports/mcp/mcpServerOptions.ts';
