import type {
  ModelMessage,
  ModelOutput,
  ModelPort,
  ModelRequest,
  ModelToolCallRef,
  ModelToolSpec,
  ModelUsage,
  StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { ModelFinishReasons } from '../../util/modelFinishReasons.ts';
import { PromptCacheUsageReader } from './promptCacheUsageReader.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import { sseParser } from './sseParser.ts';
import { SseFrames } from './sseFrames.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  REQUEST_TIMEOUT_ENV_KEY,
  ModelRequestGuard,
} from './modelRequestGuard.ts';
import { ToolRoundSanitizer } from '../../util/toolRoundSanitizer.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { TokenCount } from '../../util/tokenCount.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

// 空闲超时的库级默认与覆盖环境变量**单一来源**在 `modelRequestGuard`（四个适配器共用）：
// 这里只做再导出，保持既有公开 API 不变（测试与下游按此名引用）。
export { DEFAULT_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_ENV_KEY };

/** OpenAI 兼容模型适配器配置。 */
export interface OpenAiCompatibleConfig {
  /** 兼容端点根地址（适配器在其后追加 /chat/completions）。 */
  readonly baseUrl: string;
  /** Bearer 鉴权用的 API 密钥。 */
  readonly apiKey: string;
  /** 模型标识（同时作为端口契约的适配器名）。 */
  readonly model: string;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `OMNI_MODEL_REQUEST_TIMEOUT_MS` > `DEFAULT_REQUEST_TIMEOUT_MS`；
   * `<=0` 关闭空闲超时（仅保留调用方 `ModelRequest.signal` 的取消能力）。
   */
  readonly requestTimeoutMs?: number | undefined;
}

/** OpenAI 兼容 chat/completions 客户端（DeepSeek/OpenAI/任意兼容端点）。 */
export class OpenAiCompatibleModel implements ModelPort {
  /**
   * 流式工具槽位上界（2026-11-10 内存审计）。
   *
   * wire 的 `index` 是不可信输入且被直接当数组下标；合法并行调用（≤ 几十个）远小于此值，
   * 超过即按「不可信 index」回落 id/末块判定，避免 `toolBlocks` 变成上亿长度的稀疏数组。
   */
  private static readonly MAX_TOOL_SLOTS = 64;

  /** 适配器名（端口契约），取配置的模型标识（config.model）。 */
  public readonly name: string;
  /** 生效的请求空闲超时（毫秒，`<=0` 表示关闭）：构造期解析，见 `ModelRequestGuard`。 */
  public readonly requestTimeoutMs: number;
  /** 请求空闲超时装配器（四个适配器共用的同一份语义）。 */
  private readonly guard: ModelRequestGuard;
  /** 提示缓存命中量读取器（三家字段名不同，读取逻辑集中在 reader，本类只调用）。 */
  private readonly promptCache = new PromptCacheUsageReader();
  /**
   * 端点漏发 tool call id 时的合成 id 分配器（M51 收敛到 ToolCallIdAllocator：
   * 实例级单调，跨步/跨响应唯一——单次授权台账按 `dec:<callId>` 签发，重复 id 必拒）。
   */
  private readonly toolIds = new ToolCallIdAllocator();

  public constructor(
    /** 适配器配置：兼容端点地址、API 密钥、模型标识与可选请求空闲超时。 */
    private readonly config: OpenAiCompatibleConfig,
  ) {
    this.name = config.model;
    this.guard = new ModelRequestGuard(config.requestTimeoutMs);
    this.requestTimeoutMs = this.guard.timeoutMs;
  }

  /** 生成响应。
   * @param request 模型请求（消息、工具规格、推理强度与可选取消信号）。
   * @returns 解析后的统一输出（文本、推理、工具调用与用量）；非 2xx 时抛出结构化 ModelCallError，
   *          2xx 但响应体畸形/缺失 `choices` 时同样抛结构化错误（2026-11-08 审计 P0-1：
   *          旧实现在 `{"error":{...}}` 信封或空体上会抛裸 TypeError / 静默返回空成功）。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const guard = this.guardOf(request);
    try {
      const response = await fetch(this.endpoint(), this.buildRequest(request, guard));
      // 响应头到达即算「有进展」：为紧随其后的响应体读取续期（非流式响应体通常紧接响应头）。
      guard?.touch();
      if (!response.ok) {
        throw await ModelHttpErrors.from(response, KernelTexts.get('openAiCompatibleModel.generate.error.1'), request);
      }
      const payload = await ModelResponseShape.read(response, KernelTexts.get('openAiCompatibleModel.payload.text.1'));
      const choices = ModelResponseShape.requireArrayField(
        payload.body,
        'choices',
        KernelTexts.get('openAiCompatibleModel.choices.text.1'),
        payload.text,
      );
      // 数组元素是对象还不够：`choices[0].message` 才是内容载体，缺失时旧实现会在这里
      // 抛裸 TypeError（`choice.message` 为 undefined 后继续取字段）。
      ModelResponseShape.requireObjectField(choices[0], 'message', KernelTexts.get('openAiCompatibleModel.generate.text.1'), payload.text);
      return this.parseOutput(payload.body as ChatCompletionResponse);
    } catch (err) {
      throw this.stallAwareError(err, guard, KernelTexts.get('openAiCompatibleModel.generate.error.2'));
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成（SSE）。
   * @param request 模型请求（消息、工具规格、推理强度与可选取消信号）。
   * @param callbacks 流式回调集合：文本增量、工具调用参数增量实时推送。
   * @returns 流结束后的完整输出：文本/推理按增量顺序拼接，工具调用参数按 index 分桶
   *          渐进累积后一次性解析；末块 usage 回填供成本护栏。响应体缺失时降级为非流式 generate；
   *          非 2xx 时抛出结构化 ModelCallError。
   */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    const guard = this.guardOf(request);
    try {
      return await this.streamRequest(request, callbacks, guard);
    } catch (err) {
      throw this.stallAwareError(err, guard, KernelTexts.get('openAiCompatibleModel.stream.error.1'));
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成主体（守卫生命周期由 `stream` 掌管：武装与转发在构造期，释放与超时归类在收尾）。
   * @param request 模型请求（消息、工具规格、推理强度与可选取消信号）。
   * @param callbacks 流式回调集合：文本增量、工具调用参数增量实时推送。
   * @param guard 本次请求的空闲超时守卫（`undefined` = 既无空闲超时也无调用方信号）。
   * @returns 流结束后的完整输出（文本/推理/工具调用/用量）；响应体缺失时降级为非流式 generate。
   */
  private async streamRequest(
    request: ModelRequest,
    callbacks: StreamCallbacks,
    guard: RequestStallGuard | undefined,
  ): Promise<ModelOutput> {
    // stream_options.include_usage 让兼容端点（DeepSeek/OpenAI）在末块回传 usage，供成本护栏记账。
    // 2026-10-25：附加字段并入 buildRequest 的 body 后再序列化——旧实现先 buildRequest
    // （内部已 stringify 一次）再 bodyOf + stringify 覆盖，1.16 MB 请求体白烧约 23 ms/次。
    const init = this.buildRequest(request, guard, {
      stream: true,
      stream_options: { include_usage: true },
    });
    const response = await fetch(this.endpoint(), init);
    guard?.touch();
    if (!response.ok) {
      throw await ModelHttpErrors.from(response, KernelTexts.get('openAiCompatibleModel.streamRequest.error.1'), request);
    }
    const streamBody = response.body;
    if (streamBody === null) {
      return this.generate(request);
    }
    // 累积状态：文本块 + 推理块 + 工具调用块（含末块 usage）。工具调用必须与 generate 路径等价地
    // 回填进 ModelOutput，否则走流式（默认 runtime.live 常驻）的 agent 永远收不到 tool_calls，
    // 退化成"只吐文本、不调工具"（#P3 能力评估曾因此全量 steps:1）。
    // 推理块：DeepSeek v4 思考模式流式返回 reasoning_content，必须收集并回传，否则下轮 HTTP 400。
    const state: StreamState = {
      chunks: [],
      reasoningChunks: [],
      toolBlocks: [],
      usage: undefined,
      finishReason: undefined,
      sawDone: false,
    };
    await sseParser.read(streamBody, (event) => {
      // 每个 SSE 事件块都算「有进展」：只要流持续吐字，长响应就不会被空闲超时误杀。
      guard?.touch();
      this.handleStreamEvent(event.data, callbacks, state);
    });
    // 2026-10-28：EOF 不等于「正常完成」。既没 `finish_reason` 也没 `[DONE]` 就结束，
    // 说明连接被中途切断——半截工具参数会被 `ToolArgumentParser.parse` 当合法 JSON 执行。
    // 判据已收口到 `StreamCompleteness`（2026-11-07 审计 P0：五条通路共用同一 fail-closed 口径）。
    StreamCompleteness.assertComplete(
      { terminal: state.sawDone, finishReason: state.finishReason },
      KernelTexts.get('openAiCompatibleModel.streamRequest.text.1'),
    );
    const text = state.chunks.length > 0 ? state.chunks.join('') : undefined;
    const reasoning = state.reasoningChunks.length > 0 ? state.reasoningChunks.join('') : undefined;
    const blocks = state.toolBlocks
      .map((block) => ({ block }))
      .filter((entry): entry is { block: ToolStreamBlock } => entry.block !== undefined);
    const toolCalls =
      blocks.length > 0
        ? blocks.map(({ block }) => {
            const parsed = ToolArgumentParser.parseDetailed(block.partial);
            return {
              // 2026-11-07 审计 P1-39：端点漏发 id 时旧实现**整条丢弃**（工具调用于是消失）。
              // 合成 id，既不丢调用，也能与后续 tool_result 配对。
              // 2026-11-12 审计（M51）：合成走 ToolCallIdAllocator 单一真源——旧实现
              // `seq + slotIndex` 在稀疏槽位（{5,6} 后接 {3,4}）下跨步复现重复 id，
              // 第二步撞授权台账 duplicate。
              id: block.id ?? this.toolIds.alloc('stream-tool'),
              name: block.name ?? '',
              arguments: parsed.arguments,
              ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
            };
          })
        : undefined;
    return { text, reasoning, toolCalls, usage: state.usage, finishReason: state.finishReason };
  }

  /** 构造请求端点。
   * @returns chat/completions 完整 URL（baseUrl 追加标准路径）。
   */
  private endpoint(): string {
    return `${this.config.baseUrl}/chat/completions`;
  }

  /** 构造请求体。
   * @param request 模型请求，决定 body 内容。
   * @param guard 本次请求的空闲超时守卫（可选）；给出时以其组合信号作为 fetch signal，
   *              缺省则不带 signal（与改造前该分支逐字一致）。
   * @param bodyOverrides 流式分支的附加字段（`stream` / `stream_options`）；给出时**只序列化一次**。
   * @returns 可直接交给 fetch 的 RequestInit（POST、鉴权头与 JSON 序列化后的请求体）。
   */
  private buildRequest(
    request: ModelRequest,
    guard?: RequestStallGuard,
    bodyOverrides?: Record<string, unknown>,
  ): RequestInit {
    const body =
      bodyOverrides === undefined
        ? this.bodyOf(request)
        : { ...this.bodyOf(request), ...bodyOverrides };
    return {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      // V2：协作式取消——守卫信号已合并「空闲超时」与调用方 request.signal，取消即中断在飞请求。
      ...(guard !== undefined ? { signal: guard.signal } : {}),
    };
  }

  /**
   * 为单次请求构造空闲超时守卫（委托给共用的 {@link ModelRequestGuard}；语义与其余三个适配器一致）。
   * @param request 模型请求（其 `signal` 被转发进守卫，取消语义与改造前同）。
   * @returns 该请求专属的守卫；无需守卫时为 `undefined`。
   */
  private guardOf(request: ModelRequest): RequestStallGuard | undefined {
    return this.guard.open(request);
  }

  /**
   * 把「空闲超时」收敛为**可重试**的结构化错误；其余错误原样返回。
   * 关键区分：`guard.timedOut` 为假即中止来自**调用方取消**（上层意图），必须原样上抛 ——
   * 改造前 `AbortError` 亦不可重试（`isRetryable` 不匹配），语义不变。
   * @param err fetch / 解析阶段抛出的原始错误。
   * @param guard 本次请求的守卫（可为 `undefined`）。
   * @param label 错误消息前缀（区分普通生成与流式生成两条路径）。
   * @returns 可重试的 `ModelCallError`（空闲超时）或原始错误。
   */
  private stallAwareError(
    err: unknown,
    guard: RequestStallGuard | undefined,
    label: string,
  ): unknown {
    return this.guard.wrap(err, guard, label);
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

  /** 请求体。
   * @param request 模型请求（消息先经工具轮次规整，再转 wire 格式）。
   * @returns chat/completions 请求体：model/messages，工具非空时附 tools，
   *          reasoningEffort 非空串时透传 reasoning_effort（空串不发，避免部分端点 400），
   *          temperature 已设时透传（未设则不发，保留端点默认）。
   */
  private bodyOf(request: ModelRequest): Record<string, unknown> {
    // thinking 模式判定：与下文 reasoning_effort 透传同源——非空字符串即视为已开启。
    // 该标记会传给 toWireMessages，用于在历史 assistant 消息 reasoningContent 缺失但带
    // tool_calls 时强制注入 reasoning_content:""，避免 DeepSeek v4 等推理模型下轮 400。
    const thinking = typeof request.reasoningEffort === 'string' && request.reasoningEffort !== '';
    // 消息出栈前统一规整：丢弃 orphan tool、丢弃 tool_calls 响应不全的整段 assistant
    // 回合（#OBS-8 全链路兜底，2026-09-08 二次复现，OpenAI/DeepSeek HTTP 400）。
    const messages = this.toWireMessages(
      ToolRoundSanitizer.sanitizeToolRounds(request.messages),
      thinking,
    );
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages,
      ...(request.tools.length > 0 ? { tools: this.toWireTools(request.tools) } : {}),
    };
    // 推理强度透传（#B6）：未设或空串一律不发——DeepSeek 等端点对 reasoning_effort:""
    // 返回 HTTP 400（unknown variant，2026-09-06 实测）。非空时尊重调用方显式意图直接透传：
    // 是否真的支持由端点决定，适配器不做模型名猜测（此前用 reasoner/thinking/r1 正则门禁
    // 会误拦用户显式请求，导致"非空 reasoning_effort 透传"失败）。
    // 推理强度透传（#B6 原语义保留）：映射收在 ModelReasoningEfforts（单一实现），
    // 不再在本文件里手写条件——否则"哪条通路支持 reasoning"又要各自维护一遍。
    const reasoning = ModelReasoningEfforts.toOpenAiChat(request.reasoningEffort);
    if (reasoning !== undefined) {
      Object.assign(body, reasoning);
    }
    // 采样温度透传：仅在显式提供数值时发送（含 0——0 是合法且本次基准最需要的贪婪解码，
    // 故判据是 `typeof === 'number'` 而非真值判断，否则温度 0 会被静默丢弃）。
    if (typeof request.temperature === 'number') {
      body.temperature = request.temperature;
    }
    // 单次输出上限（2026-10-20）：显式正整数才发 max_tokens；未设即端点默认。
    if (
      typeof request.maxOutputTokens === 'number' &&
      Number.isFinite(request.maxOutputTokens) &&
      request.maxOutputTokens > 0
    ) {
      body.max_tokens = Math.floor(request.maxOutputTokens);
    }
    // 结构化输出（2026-10-11）：OpenAI Chat Completions 的 `response_format`。
    // 三条落点：json-schema → `{type:'json_schema', json_schema:{name, schema[, strict]}}`；
    // json-object → `{type:'json_object'}`；text / 缺省 → **不发该字段**（与旧行为逐字一致）。
    const responseFormat = ModelResponseFormats.toOpenAiChat(request.responseFormat);
    if (responseFormat !== undefined) {
      body.response_format = responseFormat;
    }
    return body;
  }

  /** 消息转 wire 格式。
   * @param messages 已规整的消息列表（orphan tool 与残缺 assistant 回合已被丢弃）。
   * @param thinking 思考模式标记（reasoningEffort 非空即视为开启）；为 true 时对带工具调用的
   *                 assistant 消息兜底注入 reasoning_content 空串占位，避免推理模型下轮 400。
   * @returns OpenAI wire 消息数组（tool_calls 序列化、tool_call_id 回填、reasoning_content 一致性维护）。
   */
  private toWireMessages(
    messages: readonly ModelRequest['messages'][number][],
    thinking: boolean,
  ): unknown[] {
    return messages.map((message) => {
      const wire: Record<string, unknown> = { role: message.role };
      const toolCalls = message.role === 'assistant' ? message.toolCalls : undefined;
      if (toolCalls !== undefined && toolCalls.length > 0) {
        // assistant 带 tool_calls：OpenAI 要求 arguments 为 JSON 字符串、type 固定 function。
        wire.tool_calls = toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
        }));
        // 带 tool_calls 的 assistant 消息 content 字段必须存在（空串时置 null）。
        wire.content = message.content === '' ? null : message.content;
      } else {
        wire.content = this.contentOf(message);
      }
      if (message.role === 'tool' && message.toolCallId !== undefined) {
        wire.tool_call_id = message.toolCallId;
      }
      // 思考模式回传：DeepSeek v4 等推理模型硬性要求把上一轮 assistant 的 reasoning_content
      // 原样回传，缺失即 HTTP 400（"must be passed back"，2026-09-06 实测铁证）。
      // 字段已定义时（含空串占位）一律输出：上下文组装器会在思考模式激活后给缺推理的
      // assistant 补空串，维持 reasoning_content 在对话历史中的一致性（空串已验证 200）。
      // 非思考对话（reasoningContent 为 undefined）则不注入该字段，保持 OpenAI 端点兼容。
      if (message.role === 'assistant' && message.reasoningContent !== undefined) {
        wire.reasoning_content = message.reasoningContent;
      } else if (thinking && message.role === 'assistant') {
        // 兜底（#OBS-7，2026-09-07；2026-10-31 扩到**全部** assistant）：
        // 思考模式 + 历史里 reasoningContent===undefined 时必须注入 reasoning_content:""
        // 占位——否则 DeepSeek v4 下轮 HTTP 400。原兜底只覆盖「带 tool_calls」的 assistant，
        // 漏了**纯文本** assistant：端点对同一次 thinking 会话里的快速应答偶发返回
        // **空串** reasoning_content（实测 2026-10-31，m5 冒烟 4 秒退出、0 续跑的根因），
        // 投影成 undefined ⇒ 下轮 400（"must be passed back"）。空串占位对三类形态
        // （有推理 / 无推理带工具 / 无推理纯文本）统一成立，全部已实测 200。
        wire.reasoning_content = '';
      }
      return wire;
    });
  }

  /**
   * 消息 content 转换：含图像时构造为 `[text, ...image_url]` 数组（#B1），
   * 文件附件按类型追加为图像或文本说明（#B5）；纯文本退化为字符串（向后兼容）。
   * @param message 统一消息（可能携带图像、文件附件）。
   * @returns 纯文本时返回字符串；含视觉输入时返回 `[text, ...image_url, ...附件说明]` 分段数组。
   */
  private contentOf(message: ModelMessage): unknown {
    const images = message.images;
    const imageFiles = (message.files ?? []).filter((f) => f.mediaType.startsWith('image/'));
    const textFiles = (message.files ?? []).filter((f) => !f.mediaType.startsWith('image/'));
    if (
      (images === undefined || images.length === 0) &&
      imageFiles.length === 0 &&
      textFiles.length === 0
    ) {
      return message.content;
    }
    const parts: unknown[] = [{ type: 'text', text: message.content }];
    for (const image of images ?? []) {
      if (image.url === undefined && image.data === undefined) {
        // 2026-10-21：附件水合失败（文件被清理/超限）会留下只有 path 的附件；拼
        // `base64,undefined` 会被端点 400 拒收，且错误离根因很远。显式降级为文本说明。
        parts.push({ type: 'text', text: KernelTexts.get('openAiCompatibleModel.contentOf.text.1') });
        continue;
      }
      parts.push({
        type: 'image_url',
        image_url: {
          url:
            image.url ??
            `data:${image.mediaType ?? 'application/octet-stream'};base64,${image.data ?? ''}`,
        },
      });
    }
    for (const file of imageFiles) {
      if (file.url === undefined && file.data === undefined) {
        parts.push({
          type: 'text',
          text: KernelTexts.get('openAiCompatibleModel.contentOf.text.2', { arg0: String(file.name), arg1: String(file.mediaType) }),
        });
        continue;
      }
      parts.push({
        type: 'image_url',
        image_url: {
          url: file.url ?? `data:${file.mediaType};base64,${file.data ?? ''}`,
        },
      });
    }
    // 非图片文件无法作为视觉输入，注入文件名 + MIME 的文本说明保上下文完整。
    for (const file of textFiles) {
      parts.push({ type: 'text', text: KernelTexts.get('openAiCompatibleModel.contentOf.text.3', { arg0: String(file.name), arg1: String(file.mediaType) }) });
    }
    return parts;
  }

  /** 工具转 wire 格式。
   * @param tools 统一工具规格列表。
   * @returns OpenAI tools 数组，每项为 type=function 且参数嵌套在 function 字段内的声明。
   */
  private toWireTools(tools: readonly ModelToolSpec[]): unknown[] {
    return tools.map((tool) => ({
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
  }

  /** 解析响应为统一输出。
   * @param body wire 层 JSON 响应。
   * @returns 统一模型输出（取首个 choice 的消息内容；含提示缓存命中量）；无 choice 时返回空对象。
   */
  private parseOutput(body: ChatCompletionResponse): ModelOutput {
    const choice = body.choices[0];
    if (choice === undefined) {
      return {};
    }
    const message = choice.message;
    const output: {
      reasoning?: string;
      text?: string;
      toolCalls?: readonly ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    // LR-01：保留结束原因（`length` 是截断信号，上层据此续写；旧端点缺字段则不写）。
    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
      output.finishReason =
        ModelFinishReasons.normalize(choice.finish_reason) ?? choice.finish_reason;
    }
    if (message.reasoning_content !== undefined && message.reasoning_content !== '') {
      output.reasoning = message.reasoning_content;
    }
    if (message.content !== undefined && message.content !== null && message.content !== '') {
      output.text = message.content;
    }
    if (message.tool_calls !== undefined && message.tool_calls.length > 0) {
      output.toolCalls = message.tool_calls.map((call) => this.parseToolCall(call));
    }
    // #S29 用量：OpenAI 兼容端点返回 usage.prompt_tokens / completion_tokens / total_tokens。
    // 另取提示缓存命中量（OpenAI `prompt_tokens_details.cached_tokens` 或 DeepSeek
    // `prompt_cache_hit_tokens`）——缺字段时为 undefined，读者侧据此区分「未知」与「0 命中」。
    // 2026-11-08 审计 P0-3：wire 的计数字段一律经 `TokenCount.of` 收窄（缺字段/NaN/字符串
    // 一律记 0），否则一次畸形 usage 会让成本预算的累计值变成 NaN，硬熔断从此永不触发。
    if (body.usage !== undefined && body.usage !== null) {
      output.usage = {
        promptTokens: TokenCount.of(body.usage.prompt_tokens),
        completionTokens: TokenCount.of(body.usage.completion_tokens),
        totalTokens: TokenCount.of(body.usage.total_tokens),
        cachedPromptTokens: this.promptCache.readOpenAiCompatible(body.usage),
      };
    }
    return output;
  }

  /** 解析单个工具调用。
   * @param call wire 层工具调用（参数为 JSON 字符串）。
   * @returns 统一工具调用引用（id/name/已解析参数对象）。
   */
  private parseToolCall(call: WireToolCall): ModelToolCallRef {
    const parsed = ToolArgumentParser.parseDetailed(call.function.arguments);
    return {
      // 2026-11-12 审计（M51）：非流路径此前原样透传缺失 id（undefined）——流路径合成、
      // 非流路径不合成是同适配器两条路径的双标；统一走分配器。
      id: call.id ?? this.toolIds.alloc('openai-tool'),
      name: call.function.name,
      arguments: parsed.arguments,
      ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
    };
  }

  /** 处理流式事件。
   * @param data SSE 已分帧的事件 data 负载（JSON 文本；[DONE] 终止标记直接忽略）。
   * @param callbacks 流式回调集合：文本增量经 onText、工具参数增量经 onToolInput 推出。
   * @param state 跨事件共享的累积状态：文本块、推理块、按 index 分桶的工具调用块与末块 usage。
   
   * @returns 无返回值。
   */
  private handleStreamEvent(data: string, callbacks: StreamCallbacks, state: StreamState): void {
    if (data === '[DONE]') {
      state.sawDone = true;
      return;
    }
    const json = SseFrames.parse(data, KernelTexts.get('openAiCompatibleModel.json.text.1')) as ChatCompletionChunk & {
      readonly error?: {
        readonly code?: string;
        readonly type?: string;
        readonly message?: string;
      };
      readonly usage?: {
        readonly prompt_tokens: number;
        readonly completion_tokens: number;
        readonly total_tokens: number;
        readonly prompt_tokens_details?: { readonly cached_tokens?: number };
        readonly prompt_cache_hit_tokens?: number;
      };
    };
    // 末块（choices 为空）常带 usage，回填供成本护栏记账（与 generate 路径一致）。
    // 注意：中间块常回传 usage:null，必须用 != null 同时排除 null/undefined。
    // 2026-11-08 审计 P0-3：计数字段经 `TokenCount.of` 收窄，畸形值记 0 而不是把 NaN 传给预算。
    if (json.usage != null) {
      state.usage = {
        promptTokens: TokenCount.of(json.usage.prompt_tokens),
        completionTokens: TokenCount.of(json.usage.completion_tokens),
        totalTokens: TokenCount.of(json.usage.total_tokens),
        cachedPromptTokens: this.promptCache.readOpenAiCompatible(json.usage),
      };
    }
    const delta = json.choices?.[0]?.delta;
    const finishReason = json.choices?.[0]?.finish_reason;
    if (typeof finishReason === 'string' && finishReason !== '') {
      state.finishReason = ModelFinishReasons.normalize(finishReason) ?? finishReason;
    }
    // 流中错误负载（2026-10-03 修，审计 D3）：`{"error":{…}}` 形式的帧此前因取不到
    // `choices[0].delta` 被静默忽略（error 帧根本没有 choices，直接读 choices[0] 还会
    // TypeError）。显式上抛结构化错误中断流。
    if (delta === undefined && typeof json.error === 'object' && json.error !== null) {
      throw ModelHttpErrors.streamError(
        KernelTexts.get('openAiCompatibleModel.handleStreamEvent.error.1'),
        json.error.code ?? json.error.type ?? 'unknown',
        json.error.message ?? '',
      );
    }
    // #B3 工具调用参数渐进增量（OpenAI 把参数拆成多个 arguments 片段推送）。
    // 2026-11-08 审计 P0-4：槽位不再硬编码 `tc.index ?? 0`。端点省略 index 时把**两条不同
    // 调用**（各自带 id/name）全塞进 0 号块，后到者覆盖 id/name、arguments 被拼成非法 JSON
    // ⇒ 两个工具调用塌成一个且不可执行。槽位判定见 `toolSlotOf`（index > id > 末块续传）。
    if (delta?.tool_calls !== undefined) {
      for (const tc of delta.tool_calls) {
        const slot = this.toolSlotOf(state.toolBlocks, tc);
        let block = state.toolBlocks[slot];
        if (block === undefined) {
          block = { id: tc.id, name: tc.function?.name, partial: '' };
          state.toolBlocks[slot] = block;
        }
        if (tc.id !== undefined) block.id = tc.id;
        if (tc.function?.name !== undefined) block.name = tc.function.name;
        if (tc.function?.arguments !== undefined) block.partial += tc.function.arguments;
        callbacks.onToolInput?.({ id: block.id, name: block.name, partialJson: block.partial });
      }
      // 不 early-return（2026-10-03 修，审计 D7）：部分 OpenAI 兼容实现（Gemini 兼容层、
      // 部分网关）会在**同一 delta** 里同发 content/reasoning 与 tool_calls，早退会让
      // 该段文本/推理从输出与落盘正文中消失。
    }
    if (delta?.content !== undefined && delta.content !== null && delta.content !== '') {
      callbacks.onText(delta.content);
      state.chunks.push(delta.content);
    }
    // 思考模式：收集 reasoning_content 增量，下轮回传用（DeepSeek 硬性要求）。
    if (
      delta?.reasoning_content !== undefined &&
      delta.reasoning_content !== null &&
      delta.reasoning_content !== ''
    ) {
      state.reasoningChunks.push(delta.reasoning_content);
    }
  }

  /**
   * 计算一条流式工具调用增量应落进哪个槽位（2026-11-08 审计 P0-4）。
   *
   * 旧实现 `const idx = tc.index ?? 0` 隐含假设「端点总会给 index」；省略 index 的兼容端点
   * （部分网关/代理）会把**两条独立调用**都写进 0 号块：id/name 被后到者覆盖、arguments
   * 被拼成 `{...}{...}` 非法 JSON，最终只剩一个不可执行调用。判定顺序：
   *  1. 有合法 `index` ⇒ 按端点给的槽位（协议语义，最可信）；
   *  2. 无 index 但有 `id` ⇒ 先按 id 找已存在块（同一调用的续传），找不到就**新开**一块；
   *  3. 既无 index 也无 id ⇒ 视为上一块的续传；但若本片段带来一个**不同**的函数名，
   *     说明是另一条调用，必须新开一块（否则同名/异名参数会混在同一 JSON 里）。
   * @param blocks 已累积的工具块（可能有 index 造成的空槽）。
   * @param call 当前增量（wire 层，字段均可能缺失）。
   * @returns 目标槽位下标（等于 `blocks.length` 时由调用方新建块）。
   */
  private toolSlotOf(blocks: readonly (ToolStreamBlock | undefined)[], call: WireStreamToolCall): number {
    const index = call.index;
    // 上界（2026-11-10 内存审计）：index 直接当数组下标写，端点给 `index: 1e8` 会把
    // `toolBlocks.length` 撑到上亿——后续 map/filter 对每个空洞做 HasProperty（秒级挂死），
    // 紧凑存储引擎则直接巨量分配。合法并行调用远小于此上限；越界按「不可信 index」处理，
    // 回落到 id / 末块判定（与省略 index 的兼容端点同一路径）。
    if (
      typeof index === 'number' &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < OpenAiCompatibleModel.MAX_TOOL_SLOTS
    ) {
      return index;
    }
    // exactOptionalPropertyTypes：id 可能显式是 undefined，只认字符串形态。
    const id = call.id;
    if (typeof id === 'string' && id !== '') {
      const existing = blocks.findIndex((block) => block?.id === id);
      return existing >= 0 ? existing : blocks.length;
    }
    const lastIndex = blocks.length - 1;
    const current = lastIndex >= 0 ? blocks[lastIndex] : undefined;
    if (current === undefined) {
      return blocks.length;
    }
    const name = call.function?.name;
    if (typeof name === 'string' && current.name !== undefined && name !== current.name) {
      return blocks.length;
    }
    return lastIndex;
  }
}

/** 流式累积状态：文本块 + 推理块 + 工具调用块（按槽位分桶）+ 末块 usage。 */
interface StreamState {
  chunks: string[];
  reasoningChunks: string[];
  toolBlocks: (ToolStreamBlock | undefined)[];
  usage: ModelUsage | undefined;
  finishReason: string | undefined;
  /** 是否收到过 `[DONE]` 终止标记（EOF 完整性判定用）。 */
  sawDone: boolean;
}

/** 流式累积中的一个工具调用槽位（`partial` 为尚未解析的参数 JSON 片段）。 */
interface ToolStreamBlock {
  id?: string | undefined;
  name?: string | undefined;
  partial: string;
}

/** 流式块类型。 */
interface ChatCompletionChunk {
  readonly choices: readonly {
    readonly finish_reason?: string | null;
    readonly delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: readonly WireStreamToolCall[];
    };
  }[];
}

/** 流式工具调用增量（index/id/name/arguments 均可缺失；槽位判定见 `toolSlotOf`）。 */
interface WireStreamToolCall {
  readonly index?: number | undefined;
  readonly id?: string | undefined;
  readonly function?: { readonly name?: string; readonly arguments?: string };
}

/** wire 层响应类型。 */
interface ChatCompletionResponse {
  readonly choices: readonly {
    readonly finish_reason?: string | null;
    readonly message: {
      readonly role: string;
      readonly content?: string | null;
      readonly reasoning_content?: string;
      readonly tool_calls?: readonly WireToolCall[];
    };
  }[];
  /** token 用量（#S29）。 */
  readonly usage?: {
    readonly prompt_tokens: number;
    readonly completion_tokens: number;
    readonly total_tokens: number;
    /** OpenAI 系缓存明细（命中量在 cached_tokens）。 */
    readonly prompt_tokens_details?: { readonly cached_tokens?: number };
    /** DeepSeek 系缓存命中量（与 OpenAI 明细二选一，视端点而定）。 */
    readonly prompt_cache_hit_tokens?: number;
  };
}

/** wire 层工具调用类型。 */
interface WireToolCall {
  readonly id: string;
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}
