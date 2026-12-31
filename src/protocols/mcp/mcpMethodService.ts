/**
 * MCP 请求方法表与业务处理器（`initialize` / `server/discover` / tools / resources / prompts）。
 *
 * 从 `McpServer` 拆出的第三条职责线：把「方法名 → 处理器」的注册、分发以及各方法的
 * 参数校验/结果构造收在一处。`McpServer` 只负责 `_meta` 解析、trace 关联与结果装饰，
 * 不再持有方法实现，避免单类堆积成上帝类。
 *
 * 行为契约（拆分前不变）：未知方法 → `-32601`；缺参数 → `-32602`；工具调用先过 MRTR
 * live handler，再过门禁，最后才执行；`tools/list` 保持名字升序的确定性排序。
 */
import type { McpCapabilities, McpServerInfo } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpServerOptions } from '../../contracts/ports/mcp/mcpServerOptions.ts';
import type { McpTaskRecord } from '../../contracts/ports/mcp/mcpTaskPort.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import { McpCachePolicy } from './mcpCachePolicy.ts';
import { McpCompletionService } from './mcpCompletionService.ts';
import { McpServerPayload } from './mcpServerPayload.ts';
import { McpError } from './mcpError.ts';
import { McpInputRequiredService } from './mcpInputRequiredService.ts';
import type { McpRequestHandler } from "./mcpMethodService/mcpRequestHandler.ts";
import { McpProtocol, mcpProtocol } from './mcpProtocol.ts';
import type { ParsedMcpRequestContext } from './mcpRequestContext.ts';
import { McpSkillService } from './mcpSkillService.ts';
import { McpToolObservationNotifier } from './mcpMethodService/mcpToolObservationNotifier.ts';
import { mcpToolMapper } from './mcpToolMapper.ts';

/**
 * 方法表与业务处理器。
 */
export class McpMethodService {
  /** 单次工具结果回传上限（字节）：MCP 客户端是外部消费方，大结果不得整段进 JSON 响应。 */
  public static readonly MAX_RESULT_BYTES = 8 * 1024 * 1024;

  /** 方法 → 处理器（只含请求方法；通知另由订阅服务处理）。 */
  private readonly handlers = new Map<string, McpRequestHandler>();
  /** 服务端选项（工具集 / 门禁 / 资源与提示后端 / 会话上下文）。 */
  private readonly options: McpServerOptions;
  /** 对外上报的服务端信息。 */
  private readonly serverInfo: McpServerInfo;
  /** 可缓存结果策略。 */
  private readonly cache: McpCachePolicy;
  /** MRTR 服务（tools/call 的 input_required 往返）。 */
  private readonly input: McpInputRequiredService;
  private readonly promptInput?: McpInputRequiredService;
  /** Skills 扩展处理器。 */
  private readonly skills: McpSkillService;
  /** 工具调用裁决/执行观察者（旁路审计；未注入时零开销）。 */
  private readonly observations: McpToolObservationNotifier;

  /**
   * @param options 服务端选项。
   * @param serverInfo 对外上报的服务端信息。
   * @param cache 可缓存结果策略。
   */
  public constructor(options: McpServerOptions, serverInfo: McpServerInfo, cache: McpCachePolicy) {
    this.options = options;
    this.serverInfo = serverInfo;
    this.cache = cache;
    this.input = new McpInputRequiredService(options, serverInfo);
    if (options.prompts?.inputRequired) {
      this.promptInput = new McpInputRequiredService(
        { ...options, inputRequired: options.prompts.inputRequired }, serverInfo, McpProtocol.METHOD_PROMPTS_GET,
      );
    }
    this.skills = new McpSkillService(options.skills);
    this.observations = new McpToolObservationNotifier(options.toolObserver, options.context.sessionId, options.host.log);
    this.registerHandlers();
  }

  /**
   * 按方法名分发（未知方法 → `-32601`）。
   * @param method 方法名。
   * @param params 参数。
   * @param context 请求上下文。
   * @returns 处理器结果。
   */
  public async dispatch(
    method: string,
    params: Record<string, unknown>,
    context: ParsedMcpRequestContext,
  ): Promise<unknown> {
    const handler = this.handlers.get(method);
    if (handler === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `方法不存在: ${String(method)}`);
    }
    if (method.startsWith('tasks/')) McpMethodService.assertTaskCapability(context);
    return await handler(params, context);
  }

  /**
   * 注册请求方法。
   * @returns 无返回值。
   */
  private registerHandlers(): void {
    this.handlers.set(McpProtocol.METHOD_SERVER_DISCOVER, async () => this.discover());
    this.handlers.set(McpProtocol.METHOD_TOOLS_LIST, async () => this.listTools());
    this.handlers.set(McpProtocol.METHOD_TOOLS_CALL, (params, context) =>
      this.callTool(params, context),
    );
    this.handlers.set(McpProtocol.METHOD_RESOURCES_LIST, async () => this.listResources());
    this.handlers.set(McpProtocol.METHOD_RESOURCES_READ, (params) => this.readResource(params));
    this.handlers.set(McpProtocol.METHOD_RESOURCES_TEMPLATES_LIST, async () =>
      this.listResourceTemplates(),
    );
    this.handlers.set(McpProtocol.METHOD_PROMPTS_LIST, async () => this.listPrompts());
    this.handlers.set(McpProtocol.METHOD_PROMPTS_GET, (params, context) => this.getPrompt(params, context));
    if (this.options.completions) {
      const service = new McpCompletionService(this.options.completions);
      this.handlers.set(McpProtocol.METHOD_COMPLETION_COMPLETE, async params =>
        McpServerPayload.bounded(await service.complete(params), McpMethodService.MAX_RESULT_BYTES));
    }
    if (this.options.skills !== undefined) {
      this.handlers.set(McpProtocol.METHOD_SKILLS_LIST, async () => this.skills.list());
      this.handlers.set(McpProtocol.METHOD_SKILLS_GET, async (params) => this.skills.get(params));
    }
    if (this.options.tasks !== undefined) {
      this.handlers.set(McpProtocol.METHOD_TASKS_GET, async (params) => this.getTask(params));
      this.handlers.set(McpProtocol.METHOD_TASKS_UPDATE, async (params) => this.updateTask(params));
      this.handlers.set(McpProtocol.METHOD_TASKS_CANCEL, async (params) => this.cancelTask(params));
    }
  }

  /**
   * 2026-07-28 无状态发现（不要求 initialize 握手）。
   * @returns DiscoverResult（含缓存字段）。
   */
  private discover(): unknown {
    return mcpProtocol.discoverResult(this.serverInfo, {
      capabilities: McpMethodService.capabilitiesOf(this.options),
      supportedVersions: McpProtocol.SUPPORTED_VERSIONS,
      cache: this.cache.fieldsFor(McpProtocol.METHOD_SERVER_DISCOVER),
    });
  }

  /**
   * 列举工具（确定性排序：名字升序，作为 prompt 前缀缓存的一部分）。
   *
   * 公开而非私有：`McpServer.listTools` 的既有测试缝直接调用该方法（拆分前就如此），
   * 服务端以薄委托保持这条运行时可达路径不变。
   * @returns `{tools}`。
   */
  public listTools(): unknown {
    return {
      tools: [...this.options.tools.list()]
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .map((definition) => mcpToolMapper.toDescriptor(definition)),
    };
  }

  /**
   * 调用工具：MRTR live handler → 门禁 → 执行。
   * @param params 调用参数。
   * @param context 请求上下文。
   * @returns MCP 工具结果或 `input_required` 中间结果。
   */
  private async callTool(
    params: Record<string, unknown>,
    context: ParsedMcpRequestContext,
  ): Promise<unknown> {
    const name = params['name'];
    if (typeof name !== 'string' || name === '') {
      throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, `tools/call 缺少 name`);
    }
    if (!this.options.tools.list().some((definition) => definition.name === name)) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `工具不存在: ${name}`);
    }
    const call: ToolCall = { id: this.options.host.ids.next('mcp'), name, arguments: McpMethodService.argumentsOf(params) };
    const meta = params['_meta'];
    const attestation =
      typeof meta === 'object' && meta !== null && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)[McpProtocol.META_CTX_ISOLATION]
        : undefined;
    if (this.options.cta !== undefined) {
      const verdict = this.options.cta.verify({
        attestation,
        toolName: name,
        arguments: call.arguments,
      });
      if (!verdict.ok) {
        throw new McpError(
          McpProtocol.ERROR_INVALID_PARAMS,
          `MCP CTA 校验失败（${verdict.code ?? 'UNKNOWN'}）：_meta.ctxIsolation 缺失或无效`,
        );
      }
    }
    if (this.options.tasks?.accepts(name) === true) {
      McpMethodService.assertTaskCapability(context);
      return await this.createTask(call, this.callContextOf(context), attestation);
    }
    const decision = await this.input.decide(call, params, context);
    switch (decision.kind) {
      case 'allow':
        return await this.execute(call, context);
      case 'deny':
        return mcpProtocol.toolResult(undefined, decision.message);
      case 'respond':
        return decision.isError === true
          ? mcpProtocol.toolResult(decision.output, decision.output)
          : mcpProtocol.toolResult(decision.output, undefined);
      case 'input_required':
        return this.input.resultOf(decision, call);
    }
  }

  /**
   * 执行工具（过门禁后调 ToolPort）。
   *
   * R4/p03-4：外部客户端的每次调用都要在**会话事件流 + 审计链**留痕（观察者可选注入；
   * 缺省保持旧行为）。裁决先记（`allow`/`deny`/`unavailable`），执行后再记结果。
   * @param call 工具调用。
   * @param context 请求上下文（含本次调用的取消信号）。
   * @returns MCP 工具结果。
   */
  private async execute(call: ToolCall, context: ParsedMcpRequestContext): Promise<unknown> {
    const toolContext = this.callContextOf(context);
    let denied: { output?: string | undefined; error?: string | undefined } | undefined;
    try {
      denied = await this.gateOf(call, toolContext);
    } catch (error) {
      // 门禁自身异常 = fail-closed 拒绝（`unavailable`），与策略 deny 分开记录后原样上抛。
      this.observations.decision(call, 'unavailable');
      throw error;
    }
    this.observations.decision(call, denied === undefined ? 'allow' : 'deny');
    if (denied !== undefined) {
      return mcpProtocol.toolResult(denied.output, denied.error);
    }
    this.options.gate?.assertCurrent?.();
    toolContext.signal?.throwIfAborted();
    const result = await this.options.tools.execute(call, toolContext);
    // 出站体积上限：响应体先 JSON.stringify 再写 socket，超大结果没有第二道闸。
    // 2026-12-12 CR2 M1：按**字节**截断（旧实现按 UTF-16 码元 `slice`，4 字节字符可放大到 4× 上限，
    // 且可能切断代理对产生孤立 surrogate）。
    const output = typeof result.output === 'string' && Buffer.byteLength(result.output, 'utf8') > McpMethodService.MAX_RESULT_BYTES
      ? `${McpToolObservationNotifier.truncateUtf8(result.output, McpMethodService.MAX_RESULT_BYTES)}\n…[结果超过 ${String(McpMethodService.MAX_RESULT_BYTES)} 字节，已截断]`
      : result.output;
    this.observations.execution(call, result, output);
    if (result.ok && result.error === undefined && this.options.toolContent) {
      const content = this.options.toolContent(call, { ...result, output });
      if (content) {
        const blocks = content.map(block => McpServerPayload.content(block));
        return McpServerPayload.bounded({ content: blocks, isError: false }, McpMethodService.MAX_RESULT_BYTES);
      }
    }
    return mcpProtocol.toolResult(output, result.error);
  }

  /**
   * 本次调用的工具上下文：把请求级取消信号并进装配期上下文。
   *
   * 2026-12-12 CR5/p25-4：`notifications/cancelled` 此前只关订阅，在途 `tools/call` 结构上
   * 不可取消（长工具跑满、断连不回收）。请求级信号由此下传；工具端口（shell/subagent 等）
   * 尊重 `ToolContext.signal` 即真正中止（装配期信号与请求级信号任一中止即中止）。
   * @param context 请求上下文。
   * @returns 工具上下文（无请求级信号时零构造复用装配期上下文）。
   */
  private callContextOf(context: ParsedMcpRequestContext): ToolContext {
    const perCall = context.signal;
    if (perCall === undefined && !context.reportProgress) return this.options.context;
    const base = this.options.context.signal;
    const signal = base && perCall ? AbortSignal.any([base, perCall]) : perCall ?? base;
    return { ...this.options.context, signal, ...(context.reportProgress && { reportProgress: context.reportProgress }) };
  }

  /**
   * 门禁裁决（未注入门禁时直接放行，见原 JSDoc 的安全口径）。
   * @param call 工具调用。
   * @returns 拒绝结果；放行为 undefined。
   */
  private async gateOf(
    call: ToolCall, context: ToolContext,
  ): Promise<{ output?: string | undefined; error?: string | undefined } | undefined> {
    context.signal?.throwIfAborted();
    const result = await this.options.gate?.gate(call, context.sessionId, context.signal);
    context.signal?.throwIfAborted();
    return result;
  }

  /**
   * 列举资源，末页省略可选的字符串游标。
   */
  private async listResources(): Promise<unknown> {
    if (this.options.resources === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `MCP 服务端未声明 resources 能力`);
    }
    const items = await this.options.resources.list();
    return { resources: items };
  }

  /**
   * 读取资源：后端 `{uri,text}` → 规范 `{contents:[…]}`。
   * @param params 参数。
   * @returns ReadResourceResult。
   */
  private async readResource(params: Record<string, unknown>): Promise<unknown> {
    const uri = params['uri'];
    if (typeof uri !== 'string' || uri === '') {
      throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, `resources/read 缺少 uri`);
    }
    const backend = this.options.resources;
    if (backend === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `MCP 服务端未声明 resources 能力`);
    }
    const content = await backend.read(uri);
    if (content === undefined) throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, '资源不存在', { uri });
    return McpServerPayload.bounded({ contents: [McpServerPayload.resource(content)] }, McpMethodService.MAX_RESULT_BYTES);
  }

  /**
   * 列举资源模板（未配置后端返回空列表）。
   * @returns `{resourceTemplates}`。
   */
  private async listResourceTemplates(): Promise<unknown> {
    const backend = this.options.resources;
    if (backend === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `MCP 服务端未声明 resources 能力`);
    }
    const templatesOf = backend?.templates;
    const templates = templatesOf === undefined ? [] : await templatesOf.call(backend);
    return { resourceTemplates: templates };
  }

  /**
   * 列举提示模板，末页省略可选的字符串游标。
   */
  private async listPrompts(): Promise<unknown> {
    if (this.options.prompts === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `MCP 服务端未声明 prompts 能力`);
    }
    const items = await this.options.prompts.list();
    return { prompts: items };
  }

  /**
   * 获取提示模板（未配置后端报错）。
   * @param params 参数。
   * @returns `{description, messages}`。
   */
  private async getPrompt(params: Record<string, unknown>, context: ParsedMcpRequestContext): Promise<unknown> {
    const name = params['name'];
    if (typeof name !== 'string' || name === '') {
      throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, `prompts/get 缺少 name`);
    }
    const backend = this.options.prompts;
    if (backend === undefined) {
      throw new McpError(McpProtocol.ERROR_METHOD_NOT_FOUND, `MCP 服务端未声明 prompts 能力`);
    }
    const args = McpMethodService.argumentsOf(params);
    if (this.promptInput) {
      const call = { id: this.options.host.ids.next('mcp'), name, arguments: args };
      const decision = await this.promptInput.decide(call, params, context);
      if (decision.kind === 'input_required') return this.promptInput.resultOf(decision, call);
      if (decision.kind === 'deny' || (decision.kind === 'respond' && decision.isError)) {
        throw new McpError(McpProtocol.ERROR_INVALID_PARAMS, '提示模板输入被拒绝');
      }
      if (decision.kind === 'respond') return McpServerPayload.prompt(name, decision.output, McpMethodService.MAX_RESULT_BYTES);
    }
    return McpServerPayload.prompt(name, await backend.get(name, args), McpMethodService.MAX_RESULT_BYTES);
  }

  /**
   * 异步工具 → 创建任务（先过门禁；任务执行由宿主端口负责）。
   * @param call 工具调用。
   * @returns `CreateTaskResult`（`resultType:"task"`）。
   */
  private async createTask(call: ToolCall, context: ToolContext, ctxIsolation?: unknown): Promise<unknown> {
    const backend = this.options.tasks;
    if (backend === undefined) {
      throw new McpError(
        McpProtocol.ERROR_METHOD_NOT_FOUND,
        `MCP 服务端未注入任务端口，异步任务不可用`,
      );
    }
    const denied = await this.gateOf(call, context);
    // R4/p03-4：异步任务同样是「门禁裁决」（任务执行由宿主端口负责，结果不经本服务）。
    this.observations.decision(call, denied === undefined ? 'allow' : 'deny');
    if (denied !== undefined) return mcpProtocol.toolResult(denied.output, denied.error);
    this.options.gate?.assertCurrent?.();
    context.signal?.throwIfAborted();
    const task = await backend.create({
      toolCallId: call.id,
      toolName: call.name,
      arguments: call.arguments,
      ...(ctxIsolation !== undefined ? { ctxIsolation } : {}),
    });
    return McpMethodService.taskResult(task);
  }

  /**
   * 查询任务。
   * @param params `{taskId}`。
   * @returns 任务结果快照。
   */
  private async getTask(params: Record<string, unknown>): Promise<unknown> {
    const taskId = McpMethodService.taskIdOf(params);
    const task = await this.options.tasks?.get(taskId);
    if (task === undefined) {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        `任务不存在：${taskId}`,
      );
    }
    return { ...McpMethodService.taskResult(task), resultType: 'complete' };
  }

  /**
   * 回填任务输入。
   * @param params `{taskId, inputResponses}`。
   * @returns 任务结果快照。
   */
  private async updateTask(params: Record<string, unknown>): Promise<unknown> {
    const taskId = McpMethodService.taskIdOf(params);
    const task = await this.options.tasks?.update(taskId, params['inputResponses']);
    if (task === undefined) {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        `任务不存在或不可更新：${taskId}`,
      );
    }
    return { ...McpMethodService.taskResult(task), resultType: 'complete' };
  }

  /**
   * 取消任务（协作式；端口自行决定是否真的停止）。
   * @param params `{taskId}`。
   * @returns 任务结果快照。
   */
  private async cancelTask(params: Record<string, unknown>): Promise<unknown> {
    const taskId = McpMethodService.taskIdOf(params);
    const task = await this.options.tasks?.cancel(taskId);
    if (task === undefined) {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        `任务不存在或不可取消：${taskId}`,
      );
    }
    // 2026-12-12 CR2 L3：返回快照（旧实现只回 `{resultType:'complete'}`，客户端 task loop
    // 的快照分支因此不可达，每次都要白等一轮再 tasks/get）。
    return { ...McpMethodService.taskResult(task), resultType: 'complete' };
  }

  private static assertTaskCapability(context: ParsedMcpRequestContext): void {
    const extensions = context.clientCapabilities.extensions;
    if (extensions !== undefined && Object.hasOwn(extensions, McpProtocol.EXTENSION_TASKS)) return;
    throw new McpError(McpProtocol.ERROR_MISSING_CLIENT_CAPABILITY, '任务操作需要 Tasks 扩展能力', { requiredCapabilities: { extensions: { [McpProtocol.EXTENSION_TASKS]: {} } } });
  }

  private static taskIdOf(params: Record<string, unknown>): string {
    const taskId = params['taskId'];
    if (typeof taskId !== 'string' || taskId === '') {
      throw new McpError(
        McpProtocol.ERROR_INVALID_PARAMS,
        `tasks/* 需要非空 taskId`,
      );
    }
    return taskId;
  }

  private static taskResult(task: McpTaskRecord): Record<string, unknown> {
    return {
      resultType: 'task',
      taskId: task.taskId,
      status: task.status,
      ...(task.statusMessage !== undefined ? { statusMessage: task.statusMessage } : {}),
      ...(task.ttlMs !== undefined ? { ttlMs: task.ttlMs } : {}),
      ...(task.pollIntervalMs !== undefined ? { pollIntervalMs: task.pollIntervalMs } : {}),
      ...(task.result !== undefined ? { result: task.result } : {}),
      ...(task.error !== undefined ? { error: task.error } : {}),
      ...(task.inputRequests !== undefined ? { inputRequests: task.inputRequests } : {}),
    };
  }

  /**
   * 服务端能力：按**实际注入的后端**声明（2026-11-01 接线收口）。
   *
   * 此前无条件声明 resources/prompts，而宿主两处构造（mcpServeRunner / mcpHttpServer）从不
   * 注入这两个端口 ⇒ 客户端看到的是「声明了能力、list 永远空表」——比不声明更误导（客户端
   * 会以为宿主有资源/提示可挖）。工具恒声明（内置工具集永远存在）；resources/prompts 只在
   * 后端端口注入时声明（「工具不存在优于工具撒谎」同型口径；SDK 嵌入方注入后自动恢复声明）。
   */
  private static capabilitiesOf = (options: McpServerOptions): McpCapabilities => ({
    tools: { listChanged: true },
    ...(options.completions ? { completions: {} } : {}),
    // 2026-11-04（盘点 [MAJOR] capability 谎报修正，m6-mcp-capability-honest）：
    // `resources.subscribe` 是 2025-11-25 版的字段，本仓从未实现 resources/subscribe 处理器；
    // 2026-07-28 版的订阅走 subscriptions/listen（mcpHttpServer 已实现，独立于 resources capability）。
    // 声明旧字段 = 指向不存在的处理器（客户端会来订阅然后 404）——删。
    ...(options.resources !== undefined ? { resources: { listChanged: true } } : {}),
    ...(options.prompts !== undefined ? { prompts: { listChanged: true } } : {}),
    extensions: {
      ...(options.extensions ?? {}),
      ...(options.skills !== undefined
        ? { [McpProtocol.EXTENSION_SKILLS]: { version: '1' } }
        : {}),
      ...(options.tasks !== undefined
        ? { [McpProtocol.EXTENSION_TASKS]: { version: '1' } }
        : {}),
    },
  });

/** 提取调用参数（非对象视为空参数）。 */
    private static argumentsOf = (params: Record<string, unknown>): Record<string, unknown> => {
    const raw = params['arguments'];
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  };
}
