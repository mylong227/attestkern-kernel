import type {
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelToolCallRef,
  ModelToolSpec,
  ModelUsage,
  StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { PromptCacheUsageReader } from './promptCacheUsageReader.ts';
import { ModelRequestGuard } from './modelRequestGuard.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import { sseParser, type SseEvent } from './sseParser.ts';
import { SseFrames } from './sseFrames.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { log } from '../../util/logger.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ResponsesInput } from './responsesInput.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { TokenCount } from '../../util/tokenCount.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/**
 * @beta
 * Responses API 适配器配置。
 */
export interface ResponsesConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /**
   * 起始续接 ID（**已废弃，仅保留 API 兼容**）：2026-10-03 修 D2 后请求体不再回传
   * `previous_response_id`（全量 input 自足；续接锚点与「每步投影完整历史 + 可压缩」
   * 的调用方架构不相容，见 `bodyOf` 说明）。字段保留只为既有构造点不破。
   * @deprecated 不再参与请求构造。
   */
  readonly previousResponseId?: string;
  /** 是否让服务端保存上下文（2026-10-03 修 D2 后默认 **false**；无锚点消费，存储纯属白付费）。 */
  readonly store?: boolean;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `OMNI_MODEL_REQUEST_TIMEOUT_MS` > 库级默认；`<=0` 关闭空闲超时。
   */
  readonly requestTimeoutMs?: number | undefined;
}

/** 流式累积状态。 */
interface StreamState {
  readonly text: string[];
  completed: ResponsesResponse | undefined;
  /** 流内 function_call 项的工具参数累积（`onToolInput` 渐进渲染用；终态仍以 completed 为准）。 */
  readonly toolInputs: ResponsesStreamToolInput[];
}

/** 一个流内 function_call 项的参数累积槽位。 */
interface ResponsesStreamToolInput {
  /** 输出项 id（`item.id`，delta 事件用 `item_id` 对应）。 */
  itemId: string | undefined;
  /** 工具调用 id（与后续 function_call_output 配对）。 */
  callId: string | undefined;
  /** 工具名。 */
  name: string | undefined;
  /** 已累积的参数 JSON 片段。 */
  partial: string;
}

/**
 * @beta
 * OpenAI Responses API 原生适配器：instructions 独立字段 + 扁平工具 + previous_response_id 服务端续接。
 *
 * **能力边界（如实声明）**：本通路的 wire 序列化只覆盖**文本与工具调用**；
 * `ModelMessage.images` / `.files` 发不出去，运行期由 {@link ResponsesModel.warnDroppedAttachments}
 * 记 `model.responses.attachments_dropped` 告警（**不静默、也不发空占位**）。
 * 需要多模态请用 `openai` / `anthropic` 适配器。
 */
export class ResponsesModel implements ModelPort {
  /** 适配器名（端口契约），取配置的模型标识（config.model）。 */
  public readonly name: string;
  /** 最近一次响应返回的续接 ID（**仅观测记录**：2026-10-03 修 D2 后不再随请求回传，
   *  保留它是为了诊断与既有 `responseId()` API；请求体语义见 {@link ResponsesModel.bodyOf}）。 */
  private lastResponseId: string | undefined;
  /** 提示缓存读取器：Responses 用 `input_tokens_details.cached_tokens` 表达命中。 */
  private readonly promptCache = new PromptCacheUsageReader();
  /** 请求空闲超时装配器（S2）：裸 fetch 在服务端不回包时会永不 settle ⇒ 必须收敛为有界等待。 */
  private readonly guard: ModelRequestGuard;

  public constructor(
    /** 适配器配置：端点地址、API 密钥、模型标识与续接/存储选项。 */
    private readonly config: ResponsesConfig,
  ) {
    this.name = config.model;
    this.lastResponseId = config.previousResponseId;
    this.guard = new ModelRequestGuard(config.requestTimeoutMs);
  }

  /** 当前续接 ID（下一轮请求带上，由服务端持有历史上下文）。
   * @returns 当前保存的续接 ID；尚未产生任何响应且配置未指定 previousResponseId 时为 undefined。
   */
  public responseId(): string | undefined {
    return this.lastResponseId;
  }

  /** 重置续接锚点（开新会话；服务端上下文不复用）。
   * @returns 无返回值。
   */
  public reset(): void {
    this.lastResponseId = ResponsesModel.configPrevious(this.config);
  }

  /** 生成响应。
   * @param request 模型请求（消息列表、工具规格与可选取消信号）。
   * @returns 解析后的统一输出（文本、推理摘要、工具调用与用量）；HTTP 非 2xx 时抛出错误，
   *          2xx 但响应体畸形/缺失 `output` 数组时同样抛结构化 ModelCallError
   *          （2026-11-08 审计 P0-1：旧实现 `body.output ?? []` 把 `{}` 静默吃成空成功）。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      const response = await fetch(this.endpoint(), this.buildRequest(request, false, guard));
      guard?.touch();
      if (!response.ok) {
        // 2026-10-03 修（审计 D1）：裸 `Error` 无 status/retryable 字段，429/5xx 永不重试。
        throw await ModelHttpErrors.from(response, KernelTexts.get('responsesModel.generate.error.1'), request);
      }
      const payload = await ModelResponseShape.read(response, 'Responses');
      ModelResponseShape.requireArrayField(payload.body, 'output', 'Responses', payload.text);
      return this.parseOutput(payload.body as ResponsesResponse);
    } catch (error) {
      throw this.guard.wrap(error, guard, KernelTexts.get('responsesModel.generate.error.2'));
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成（SSE：文本增量实时回调，终态以 response.completed 为准）。
   * @param request 模型请求（消息列表、工具规格与可选取消信号）。
   * @param callbacks 流式回调集合：文本增量经 onText 实时推送。
   * @returns 流结束后的完整输出：优先取 response.completed 终态事件的解析结果，
   *          若流中断未收到终态则退回已累积文本拼接；响应体缺失时降级为非流式 generate。
   */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      return await this.streamRequest(request, callbacks, guard);
    } catch (error) {
      throw this.guard.wrap(error, guard, KernelTexts.get('responsesModel.stream.error.1'));
    } finally {
      guard?.dispose();
    }
  }

  /**
   * 流式生成主体（守卫生命周期由 `stream` 掌管）。
   * @param request 模型请求。
   * @param callbacks 流式回调集合。
   * @param guard 本次请求的空闲超时守卫（`undefined` = 既无空闲超时也无调用方信号）。
   * @returns 流结束后的完整输出。
   */
  private async streamRequest(
    request: ModelRequest,
    callbacks: StreamCallbacks,
    guard: RequestStallGuard | undefined,
  ): Promise<ModelOutput> {
    const response = await fetch(this.endpoint(), this.buildRequest(request, true, guard));
    guard?.touch();
    if (!response.ok) {
      // 2026-10-03 修（审计 D1）：同 generate 路径，结构化错误让 429/5xx 可重试。
      throw await ModelHttpErrors.from(response, KernelTexts.get('responsesModel.streamRequest.error.1'));
    }
    const streamBody = response.body;
    if (streamBody === null) {
      return this.generate(request);
    }
    const state: StreamState = { text: [], completed: undefined, toolInputs: [] };
    await sseParser.read(streamBody, (event) => {
      // 每个 SSE 事件块都算「有进展」：只要流持续吐字，长响应就不会被空闲超时误杀。
      guard?.touch();
      this.handleStreamEvent(event, callbacks, state);
    });
    // 完成性判据（2026-11-07 审计 P0）：Responses 以 response.completed / incomplete 收尾；
    // EOF 前没见过终态事件 ⇒ 连接被切断，半截输出/工具参数不得当成功。
    StreamCompleteness.assertComplete({ terminal: state.completed !== undefined }, 'Responses');
    return state.completed === undefined
      ? { text: state.text.join('') }
      : this.parseOutput(state.completed);
  }

  /** 构造请求端点。
   * @returns Responses API 完整 URL（baseUrl 追加 /responses 路径）。
   */
  private endpoint(): string {
    return `${this.config.baseUrl}/responses`;
  }

  /** 构造请求体（stream 时不带 previous_response_id 亦可，此处统一带上以支持续接）。
   * @param request 模型请求，决定 body 内容与是否透传取消信号。
   * @param stream true 表示请求 SSE 流式响应，false 表示一次性 JSON 响应。
   * @param guard 本次请求的空闲超时守卫（可选）；给出时以其组合信号作为 fetch signal。
   * @returns 可直接交给 fetch 的 RequestInit（POST 方法、鉴权头与 JSON 序列化后的请求体）。
   */
  private buildRequest(
    request: ModelRequest,
    stream: boolean,
    guard?: RequestStallGuard,
  ): RequestInit {
    return {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ ...this.bodyOf(request), stream }),
      // V2：协作式取消——signal 存在时透传给 fetch，取消即中断在飞请求。
      // S2：改为守卫的组合信号（空闲超时 ∪ 调用方取消），二者任一触发都中断在飞请求。
      ...(guard !== undefined
        ? { signal: guard.signal }
        : request.signal !== undefined
          ? { signal: request.signal }
          : {}),
    };
  }

  /** 请求头。
   * @returns 含 JSON Content-Type 与 Bearer 鉴权的请求头集合。
   */
  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.config.apiKey}`,
    };
  }

  /**
   * 请求体。
   *
   * **不再回传 `previous_response_id`（2026-10-03 修，审计 D2）**：本 harness 的调用方
   * （stepContextBuilder）每步都投影**完整事件历史**——全量 input 本就自足；此前在
   * `lastResponseId` 存在时又追加续接锚点，服务端会把已存的对话前置、客户端再原样发一遍，
   * 自第二回合起历史在 prompt 里成倍重复（输入 token 近乎翻倍，且逐回合累积）。
   * 且压缩（compaction）会改写投影历史，服务端锚点根本无法表达「历史被折叠」⇒
   * 全量 input 是与本 harness 架构唯一自洽的模式。`store` 也相应默认 **false**：
   * 没有锚点消费，服务端存储纯属白付费（可经 config.store 显式开启）。
   *
   * @param request 模型请求，提供消息与工具规格。
   * @returns Responses API 请求体：model/input/tools/store，外加 instructions（非空时）。
   */
  private bodyOf(request: ModelRequest): Record<string, unknown> {
    this.warnDroppedAttachments(request.messages);
    const { instructions, input } = this.splitSystem(request.messages);
    const body: Record<string, unknown> = {
      model: this.config.model,
      input,
      tools: this.toWireTools(request.tools),
      store: this.config.store ?? false,
    };
    if (instructions !== '') {
      body['instructions'] = instructions;
    }
    // 结构化输出（2026-10-11）：Responses API 走 `text.format`（**不是** Chat Completions 的
    // `response_format`）——两处字段名不同，正是本仓把映射收进 ModelResponseFormats 的原因。
    // 推理强度（2026-10-11）：Responses 走 `reasoning: {effort}` —— 此前本通路**完全忽略**该意图。
    const reasoning = ModelReasoningEfforts.toResponses(request.reasoningEffort);
    if (reasoning !== undefined) {
      Object.assign(body, reasoning);
    }
    const text = ModelResponseFormats.toResponsesText(request.responseFormat);
    if (text !== undefined) {
      body['text'] = text;
    }
    return body;
  }

  /**
   * 附件（图像 / 文件）在本通路上**发不出去**——显式告警，绝不静默。
   *
   * 为什么要有它（2026-10-11 取证）：`splitSystem` 把每条消息投影成 `{role, content}`，
   * 而 `ModelMessage.images` / `.files` 根本不在投影里 ⇒ 用户在会话里贴的图会**无声消失**，
   * 模型照着纯文本作答，而调用方以为图已经发出去了。同仓 `llamaCppModel` 至少记一条 debug，
   * 这里连 debug 都没有——属"声明与实现不一致"（`viewImageTool` 只声明 openai/anthropic 支持，
   * 说明边界本来是清楚的，但**没有任何运行期信号**）。
   *
   * 处置口径：**不改协议序列化**（本仓纪律：无真实样本不推断 Responses 的多模态 wire 格式），
   * 只把"丢了什么、该换哪条通路"如实报出来。要真正支持，须先取得该 API 的可复核样本。
   * @param messages 即将发出的消息列表。
   * @returns 无返回值。
   */
  private warnDroppedAttachments(messages: readonly ModelRequest['messages'][number][]): void {
    let images = 0;
    let files = 0;
    for (const message of messages) {
      images += message.images?.length ?? 0;
      files += message.files?.length ?? 0;
    }
    if (images === 0 && files === 0) {
      return;
    }
    log.warn('model.responses.attachments_dropped', {
      images,
      files,
      hint:
        KernelTexts.get('responsesModel.warnDroppedAttachments.hint.1') +
        KernelTexts.get('responsesModel.warnDroppedAttachments.hint.2'),
    });
  }

  /**
   * 拆分 system 消息（Responses API 用独立 `instructions` 字段）。
   *
   * **只有开头连续的 system 消息**才提升进 `instructions`；出现在事件历史**之后**的 system
   * 消息（典型：每步随查询变化的 repo-map 尾段）**留在原位**（Responses 的 `input` 项本就允许
   * `role:'system'`）。理由与 Anthropic 适配器同源：`instructions` 排在**所有 input 之前**，
   * 把逐步变化的尾段提升上去会让其后整段事件历史每步都重新计费——`StepContextBuilder` 的
   * 「动态段置尾」治理（P_prefix）会在 wire 层被静默撤销。
   *
   * @param messages 完整消息列表。
   * @returns `instructions`（开头连续 system 以空行拼接；无则空串）与 `input` 数组
   *          （保留原角色与顺序，头部 system 已被剥离；工具轮转成 Responses 的
   *          `function_call` / `function_call_output` 项）。
   */
  private splitSystem(messages: readonly ModelRequest['messages'][number][]): {
    instructions: string;
    input: unknown[];
  } {
    let head = 0;
    while (head < messages.length && messages[head]?.role === 'system') {
      head += 1;
    }
    return {
      instructions: messages
        .slice(0, head)
        .map((message) => message.content)
        .join('\n\n'),
      input: messages.slice(head).flatMap((message) => ResponsesInput.itemsOf(message)),
    };
  }

  /** 工具转 wire 格式（Responses 为扁平结构，无 function 嵌套）。
   * @param tools 统一工具规格列表。
   * @returns Responses API tools 数组，每项为 type=function 的扁平声明。
   */
  private toWireTools(tools: readonly ModelToolSpec[]): unknown[] {
    return tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  /** 解析响应为统一输出，并记录续接锚点。
   * @param body wire 层 JSON 响应。
   * @returns 统一模型输出；副作用：以 body.id 更新 lastResponseId 供下轮续接。
   */
  private parseOutput(body: ResponsesResponse): ModelOutput {
    this.lastResponseId = body.id;
    const items = body.output ?? [];
    const output: {
      reasoning?: string;
      text?: string;
      toolCalls?: readonly ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    // LR-01：Responses 用 status/incomplete_details 表达结束原因；`max_output_tokens` = 截断。
    if (body.status === 'incomplete' && body.incomplete_details?.reason === 'max_output_tokens') {
      output.finishReason = 'length';
    } else if (typeof body.status === 'string' && body.status !== '') {
      output.finishReason = body.status === 'completed' ? 'stop' : body.status;
    }
    const reasoning = this.collectReasoning(items);
    if (reasoning !== '') {
      output.reasoning = reasoning;
    }
    const text = this.collectText(items);
    if (text !== '') {
      output.text = text;
    }
    const toolCalls = this.collectToolCalls(items);
    if (toolCalls.length > 0) {
      output.toolCalls = toolCalls;
    }
    // #S29 用量：Responses API 返回 usage.input_tokens / output_tokens / total_tokens。
    // 另取提示缓存命中量 `input_tokens_details.cached_tokens`（缺字段为 undefined，与 0 命中区分）。
    // 2026-11-08 审计 P0-3：计数字段经 `TokenCount.of` 收窄（缺字段/NaN 记 0），防止 NaN 污染预算。
    if (body.usage !== undefined && body.usage !== null) {
      output.usage = {
        promptTokens: TokenCount.of(body.usage.input_tokens),
        completionTokens: TokenCount.of(body.usage.output_tokens),
        totalTokens: TokenCount.of(body.usage.total_tokens),
        cachedPromptTokens: this.promptCache.readResponses(body.usage),
      };
    }
    return output;
  }

  /** 收集 reasoning 摘要文本。
   * @param items wire 层输出项列表。
   * @returns 所有 reasoning 项 summary 文本按序以换行拼接；无 reasoning 项时为空串。
   */
  private collectReasoning(items: readonly ResponsesOutputItem[]): string {
    return items
      .filter((item) => item.type === 'reasoning')
      .flatMap((item) => item.summary ?? [])
      .map((entry) => entry.text)
      .join('\n');
  }

  /** 收集输出文本。
   * @param items wire 层输出项列表。
   * @returns 所有 message 项 content 文本按序直接拼接；无 message 项时为空串。
   */
  private collectText(items: readonly ResponsesOutputItem[]): string {
    return items
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? [])
      .map((entry) => entry.text)
      .join('');
  }

  /** 收集函数调用。
   * @param items wire 层输出项列表。
   * @returns 所有 function_call 项转成的统一工具调用引用（id/name/已解析参数对象）；
   *          无函数调用时为空数组。
   */
  private collectToolCalls(items: readonly ResponsesOutputItem[]): readonly ModelToolCallRef[] {
    return items
      .filter((item) => item.type === 'function_call' && item.name !== undefined)
      .map((item) => ({
        id: item.call_id ?? '',
        name: item.name ?? '',
        // 2026-11-08 审计 P1-6：解析诊断（parseError）随调用一起回传，执行器据此 fail-closed。
        ...ResponsesModel.parseArguments(item.arguments),
      }));
  }

  /**
   * 处理流式事件。
   *
   * 2026-11-08 审计 P1-7：事件类型不再只认 SSE 的 `event:` 行——Responses 官方流是
   * 「只有 data 行」的合法形态（`event` 缺省为 `message`），旧实现按 `event.event` 分派，
   * 数据帧全部被忽略后在 EOF 抛「流不完整」。现按 `event.event !== 'message'` ? event 名 :
   * JSON 内的 `type` 派生 kind；无法解析的 data 帧按 `SseFrames.parse` 同一口径抛结构化
   * `ModelCallError`（不可重试），而不是静默丢弃。
   *
   * 同时补齐 `onToolInput`（审计 P1-7 后半）：`response.output_item.added`（function_call）
   * 给出 id/name，`response.function_call_arguments.delta` 给出参数增量；与 OpenAI 兼容 /
   * Anthropic 两条通路一致地实时推送 `{id,name,partialJson}`。
   * @param event SSE 已分帧的事件（event 名与 data 负载）。
   * @param callbacks 流式回调集合：文本增量经 onText、工具参数增量经 onToolInput 推出。
   * @param state 跨事件共享的累积状态：text 收集增量，completed 暂存终态响应，
   *              toolInputs 按 output item 累积工具参数。
   * @returns 无返回值。
   */
  private handleStreamEvent(event: SseEvent, callbacks: StreamCallbacks, state: StreamState): void {
    if (event.data === '[DONE]') {
      return;
    }
    const json = ResponsesModel.parseFrame(event.data);
    const kind =
      event.event !== 'message'
        ? event.event
        : typeof json['type'] === 'string'
          ? (json['type'] as string)
          : event.event;
    // 流中错误事件（2026-10-03 修，审计 D3）：`error` 与 `response.failed` 负载此前被静默
    // 丢弃，半截输出被当成成功。出现即中断流并上抛结构化错误（overloaded/限流可重试）。
    if (kind === 'error' || kind === 'response.failed') {
      const err = json['error'];
      const info =
        typeof err === 'object' && err !== null
          ? (err as { code?: string; type?: string; message?: string })
          : undefined;
      throw ModelHttpErrors.streamError(
        'Responses',
        info?.code ?? info?.type ?? kind,
        info?.message ?? '',
      );
    }
    if (kind === 'response.output_text.delta') {
      const delta = this.deltaOf(json);
      if (delta !== '') {
        callbacks.onText(delta);
        state.text.push(delta);
      }
      return;
    }
    if (kind === 'response.output_item.added') {
      this.handleOutputItemAdded(json, callbacks, state);
      return;
    }
    if (kind === 'response.function_call_arguments.delta') {
      this.handleFunctionArgumentsDelta(json, callbacks, state);
      return;
    }
    if (kind === 'response.completed' || kind === 'response.incomplete') {
      const response = json['response'] as ResponsesResponse | undefined;
      if (response !== undefined) {
        state.completed = response;
      }
    }
  }

  /**
   * 提取增量文本。
   * @param json 已解析的事件 JSON 对象。
   * @returns 事件负载中的 delta 字符串；缺失或非字符串时为空串（调用方据此跳过空增量）。
   */
  private deltaOf(json: Record<string, unknown>): string {
    const delta = json['delta'];
    return typeof delta === 'string' ? delta : '';
  }

  /**
   * 记录 `response.output_item.added` 里的 function_call 项并推送首个工具参数增量。
   * @param json 已解析的事件 JSON。
   * @param callbacks 流式回调集合（onToolInput 可选）。
   * @param state 跨事件累积状态（toolInputs 就地追加）。
   * @returns 无返回值（非 function_call 项直接忽略）。
   */
  private handleOutputItemAdded(
    json: Record<string, unknown>,
    callbacks: StreamCallbacks,
    state: StreamState,
  ): void {
    const item = ResponsesModel.recordOf(json['item']);
    if (item === undefined || item['type'] !== 'function_call') {
      return;
    }
    const entry: ResponsesStreamToolInput = {
      itemId: ResponsesModel.stringOf(item['id']),
      callId: ResponsesModel.stringOf(item['call_id']),
      name: ResponsesModel.stringOf(item['name']),
      partial: typeof item['arguments'] === 'string' ? (item['arguments'] as string) : '',
    };
    state.toolInputs.push(entry);
    callbacks.onToolInput?.({
      id: entry.callId ?? entry.itemId,
      name: entry.name,
      partialJson: entry.partial,
    });
  }

  /**
   * 累积 `response.function_call_arguments.delta` 的参数片段并推送。
   * @param json 已解析的事件 JSON（`item_id` 定位；缺失时回退到最近一个 function_call 项）。
   * @param callbacks 流式回调集合（onToolInput 可选）。
   * @param state 跨事件累积状态（toolInputs 就地更新）。
   * @returns 无返回值（无 delta 或无对应工具项时静默跳过）。
   */
  private handleFunctionArgumentsDelta(
    json: Record<string, unknown>,
    callbacks: StreamCallbacks,
    state: StreamState,
  ): void {
    const delta = this.deltaOf(json);
    if (delta === '') {
      return;
    }
    const itemId = ResponsesModel.stringOf(json['item_id']);
    const matched = itemId === undefined ? undefined : state.toolInputs.find((e) => e.itemId === itemId);
    const entry = matched ?? state.toolInputs[state.toolInputs.length - 1];
    if (entry === undefined) {
      return;
    }
    entry.partial += delta;
    callbacks.onToolInput?.({
      id: entry.callId ?? entry.itemId,
      name: entry.name,
      partialJson: entry.partial,
    });
  }

  /**
   * 解析一帧事件 data；非法 JSON / 非对象都抛结构化不可重试错误（fail-closed）。
   *
   * 旧实现 `parseEventJson` 静默返回 undefined 丢弃畸形帧，流会在缺帧的情况下「继续成功」；
   * 与 `SseFrames.parse` 的口径（2026-11-07 审计 P0）不一致。
   * @param data SSE 事件 data 负载。
   * @returns 解析后的 JSON 对象。
   * @throws ModelCallError data 不是合法 JSON 对象（retryable=false，消息截断到 200 字符）。
   */
  private static parseFrame(data: string): Record<string, unknown> {
    const parsed = SseFrames.parse(data, 'Responses');
    const record = ResponsesModel.recordOf(parsed);
    if (record === undefined) {
      throw new ModelCallError(KernelTexts.get('responsesModel.parseFrame.error.1', { arg0: String(data.slice(0, 200)) }), {
        retryable: false,
      });
    }
    return record;
  }

  /**
   * 把未知值窄化为普通对象（排除 null / 数组 / 标量）。
   * @param value 待窄化的值。
   * @returns 普通对象；不满足时 undefined。
   */
  private static recordOf(value: unknown): Record<string, unknown> | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  }

  /**
   * 把未知值窄化为非空字符串。
   * @param value 待窄化的值。
   * @returns 非空字符串；其它形态为 undefined。
   */
  private static stringOf(value: unknown): string | undefined {
    return typeof value === 'string' && value !== '' ? value : undefined;
  }

  /**
   * 解析工具参数 JSON（统一走 `ToolArgumentParser.parseDetailed`）。
   *
   * 2026-11-08 审计 P1-6：旧实现解析失败只记温日志并回退 `{}`，**不设 `parseError`**；
   * 执行器（`stepToolExecutor`）只在 `parseError` 存在时拒绝执行 ⇒ 截断参数会带着空对象
   * 真正跑起来。与 OpenAI / Anthropic / Ollama 三条通路统一：不可修复时把错误写进
   * `parseError`，由执行器 fail-closed。
   * @param raw wire 层参数文本（可缺失 / 空串，表示无参数）。
   * @returns 参数对象与可选 parseError。
   */
  private static parseArguments(raw: string | undefined): {
    readonly arguments: Record<string, unknown>;
    readonly parseError?: string;
  } {
    if (raw === undefined || raw === '') {
      return { arguments: {} };
    }
    const parsed = ToolArgumentParser.parseDetailed(raw);
    return {
      arguments: parsed.arguments,
      ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
    };
  }
  /**
   * configPrevious — module-level helper moved into ResponsesModel.
   * @param {ResponsesConfig} config - config
   * @returns {string | undefined} - result
   */
  private static configPrevious(config: ResponsesConfig): string | undefined {
    return config.previousResponseId;
  }
}

/** 取配置里的起始续接 ID。
 * @param config 适配器配置。
 * @returns 配置指定的 previousResponseId；未配置时为 undefined（开新会话）。
 */

/** wire 层响应。 */
interface ResponsesResponse {
  readonly id: string;
  /** 响应状态（`completed` / `incomplete` / `failed`；LR-01）。 */
  readonly status?: string;
  /** 未完成原因（`max_output_tokens` 表示输出被截断；LR-01）。 */
  readonly incomplete_details?: { readonly reason?: string } | null;
  readonly output?: readonly ResponsesOutputItem[];
  /** token 用量（#S29）。 */
  readonly usage?: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly total_tokens: number;
    readonly input_tokens_details?: { readonly cached_tokens?: number };
  };
}

/** wire 层输出项：reasoning / message / function_call。 */
interface ResponsesOutputItem {
  readonly type: string;
  readonly call_id?: string;
  readonly name?: string;
  readonly arguments?: string;
  readonly summary?: readonly { readonly text: string }[];
  readonly content?: readonly { readonly text: string }[];
}
