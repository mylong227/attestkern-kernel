import { ModelEndpointGuard } from './modelEndpointGuard.ts';
import type {
ModelOutput,
ModelPort,
ModelRequest,
ModelToolCallRef,
ModelToolSpec,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { log } from '../../util/logger.ts';
import { TokenCount } from '../../util/tokenCount.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ModelRequestGuard } from './modelRequestGuard.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import { PromptCacheUsageReader } from './promptCacheUsageReader.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import { ResponsesInput } from './responsesInput.ts';
import type { ResponsesConfig } from "./responsesModel/responsesConfig.ts";
import { ResponsesStreamAccumulator } from './responsesStreamAccumulator.ts';
import type { ResponsesOutputItem } from './responsesTypes/responsesOutputItem.ts';
import type { ResponsesResponse } from './responsesTypes/responsesResponse.ts';
import { sseParser } from './sseParser.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';
export type { ResponsesConfig } from "./responsesModel/responsesConfig.ts";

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
  /** 端点漏发 call_id 时的合成 id 分配器（M51 单一真源，实例级单调）。 */
  private readonly toolIds = new ToolCallIdAllocator();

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
    this.lastResponseId = this.config.previousResponseId;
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
        throw await ModelHttpErrors.from(response, `模型请求失败`, request);
      }
      const payload = await ModelResponseShape.read(response, 'Responses', {
        timedOutOf: () => guard?.timedOut === true,
      });
      return this.parseOutput(payload.body as ResponsesResponse, payload.text);
    } catch (error) {
      throw this.guard.wrap(error, guard, `Responses 模型请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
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
      throw this.guard.wrap(error, guard, `Responses 模型流式请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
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
      throw await ModelHttpErrors.from(response, `模型流式请求失败`);
    }
    const streamBody = response.body;
    if (streamBody === null) {
      return this.generate(request);
    }
    const accumulator = new ResponsesStreamAccumulator(callbacks);
    await sseParser.read(streamBody, (event) => {
      // 每个 SSE 事件块都算「有进展」：只要流持续吐字，长响应就不会被空闲超时误杀。
      guard?.touch();
      accumulator.handle(event);
    });
    // 完成性判据（2026-11-07 审计 P0）：Responses 以 response.completed / incomplete 收尾；
    // EOF 前没见过终态事件 ⇒ 连接被切断，半截输出/工具参数不得当成功。
    const completed = accumulator.completedOf();
    // 终态事件是 StreamCompleteness 的通过条件；通过即 completed 必存在。
    StreamCompleteness.assertComplete({ terminal: completed !== undefined }, 'Responses');
    return this.parseOutput(completed as ResponsesResponse);
  }

  /** 构造请求端点。
   * @returns Responses API 完整 URL（baseUrl 追加 /responses 路径）。
   */
  private endpoint(): string {
    return ModelEndpointGuard.assert(`${this.config.baseUrl}/responses`);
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
      // 结构事实：守卫未定义 ⟺ 调用方没有 signal（ModelRequestGuard.open 的契约），
      // 因此这里不需要再回退 `request.signal`（该分支不可达）。
      ...(guard !== undefined ? { signal: guard.signal } : {}),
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
    if (request.maxOutputTokens !== undefined) {
      body['max_output_tokens'] = request.maxOutputTokens;
    }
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
        `Responses 通路只序列化文本与工具调用；多模态附件请改用 openai 或 anthropic 适配器` +
        `（本适配器**不**发送空占位，以免模型以为收到了附件）`,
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
   * @param rawText 端点返回的**原始响应文本**（可选）：`generate` 路径直接传 `payload.text`，
   *   畸形错误摘要因此是端点真实字节而不是「重新序列化后的 JSON」（R4/p21-5）；
   *   流式路径没有整份原文，缺省退回有界摘要（见 {@link ModelResponseShape.boundedSummary}）。
   * @returns 统一模型输出；副作用：以 body.id 更新 lastResponseId 供下轮续接。
   */
  private parseOutput(body: ResponsesResponse, rawText?: string): ModelOutput {
    // R4/p21-5：不再对整份响应体 `JSON.stringify`——那是每步一次的无谓序列化 + 一份临时大
    // 字符串的内存尖峰，且会丢掉端点真实字节。有原文用原文；没有才做**有界**摘要（无整份序列化）。
    const digest =
      rawText !== undefined && rawText !== ''
        ? rawText
        : ModelResponseShape.boundedSummary(body);
    const items = ModelResponseShape.requireArrayField(
      body,
      'output',
      'Responses',
      digest,
    ) as readonly ResponsesOutputItem[];
    this.lastResponseId = body.id;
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
    // 2026-12-12 CR P1-3：判据与 OpenAI 兼容通路共用 `TokenCount.usageOf`——缺任一侧主计数
    // 即整条 usage 不可用（此前经 `TokenCount.of` 收窄成全 0，成本账本记 $0、硬预算永不熔断）。
    if (body.usage !== undefined && body.usage !== null) {
      const usage = TokenCount.usageOf(
        body.usage.input_tokens,
        body.usage.output_tokens,
        body.usage.total_tokens,
        this.promptCache.readResponses(body.usage),
      );
      if (usage !== undefined) output.usage = usage;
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
      .filter(
        (item): item is ResponsesOutputItem & { readonly name: string } =>
          item.type === 'function_call' && item.name !== undefined,
      )
      .map((item) => ({
        // 2026-11-12 审计（M51）：缺失 id 走分配器合成——旧实现合成**空串**，
        // function_call ⇄ function_call_output 配对断裂且多条调用非唯一。
        id: item.call_id ?? this.toolIds.alloc('responses-tool'),
        name: item.name,
        // 2026-11-08 审计 P1-6：解析诊断（parseError）随调用一起回传，执行器据此 fail-closed。
        ...ResponsesModel.parseArguments(item.arguments),
      }));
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
    readonly repaired?: boolean;
  } {
    if (raw === undefined || raw === '') {
      return { arguments: {} };
    }
    const parsed = ToolArgumentParser.parseDetailed(raw);
    return {
      arguments: parsed.arguments,
      ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
      ...(parsed.repaired === true ? { repaired: true } : {}),
    };
  }
}
