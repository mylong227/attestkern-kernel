import { ModelEndpointGuard } from './modelEndpointGuard.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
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
import { TokenCount } from '../../util/tokenCount.ts';
import { ToolRoundSanitizer } from '../../util/toolRoundSanitizer.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import {
DEFAULT_REQUEST_TIMEOUT_MS,
ModelRequestGuard,
REQUEST_TIMEOUT_ENV_KEY,
} from './modelRequestGuard.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import type { OpenAiCompatibleConfig } from "./openAiCompatibleModel/openAiCompatibleConfig.ts";
import type { StreamState } from "./openAiCompatibleModel/streamState.ts";
import { PromptCacheUsageReader } from './promptCacheUsageReader.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import { SseFrames } from './sseFrames.ts';
import { sseParser } from './sseParser.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';

// 空闲超时的库级默认与覆盖环境变量**单一来源**在 `modelRequestGuard`（四个适配器共用）：
// 这里只做再导出，保持既有公开 API 不变（测试与下游按此名引用）。
export type { OpenAiCompatibleConfig } from "./openAiCompatibleModel/openAiCompatibleConfig.ts";
export { DEFAULT_REQUEST_TIMEOUT_MS,REQUEST_TIMEOUT_ENV_KEY };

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
        throw await ModelHttpErrors.from(response, `模型请求失败`, request);
      }
      const payload = await ModelResponseShape.read(response, `OpenAI 兼容`, {
        timedOutOf: () => guard?.timedOut === true,
      });
      const choices = ModelResponseShape.requireArrayField(
        payload.body,
        'choices',
        `OpenAI 兼容`,
        payload.text,
      );
      // 数组元素是对象还不够：`choices[0].message` 才是内容载体，缺失时旧实现会在这里
      // 抛裸 TypeError（`choice.message` 为 undefined 后继续取字段）。
      ModelResponseShape.requireObjectField(choices[0], 'message', `OpenAI 兼容`, payload.text);
      return this.parseOutput(payload.body as ChatCompletionResponse, payload.text);
    } catch (err) {
      throw this.stallAwareError(err, guard, `模型请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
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
      throw this.stallAwareError(err, guard, `模型流式请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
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
      throw await ModelHttpErrors.from(response, `模型流式请求失败`, request);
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
    try {
      await sseParser.read(streamBody, (event) => {
        // 每个 SSE 事件块都算「有进展」：只要流持续吐字，长响应就不会被空闲超时误杀。
        guard?.touch();
        this.handleStreamEvent(event.data, callbacks, state);
      });
      if (state.error !== undefined) throw state.error;
      // 2026-10-28：EOF 不等于「正常完成」。既没 `finish_reason` 也没 `[DONE]` 就结束，
      // 说明连接被中途切断——半截工具参数会被 `ToolArgumentParser.parse` 当合法 JSON 执行。
      // 判据已收口到 `StreamCompleteness`（2026-11-07 审计 P0：五条通路共用同一 fail-closed 口径）。
      StreamCompleteness.assertComplete(
        { terminal: state.sawDone, finishReason: state.finishReason },
        `OpenAI 兼容`,
      );
    } catch (error) {
      const failure = request.signal?.aborted === true ? error : state.error ?? error;
      // R4/p21-2：取消/失败都保留**已发生**的 usage（取消不再丢账；结构化错误原样带用量）。
      throw CancelledModelCallError.attach(failure, request.signal, state.usage);
    }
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
              ...(parsed.repaired === true ? { repaired: true } : {}),
            };
          })
        : undefined;
    return {
      text, reasoning, toolCalls, usage: state.usage, finishReason: state.finishReason,
      ...(reasoning !== undefined && reasoning !== '' ? { thinking: { text: reasoning } } : {}),
    };
  }

  /** 构造请求端点。
   * @returns chat/completions 完整 URL（baseUrl 追加标准路径）。
   */
  private endpoint(): string {
    return ModelEndpointGuard.assert(`${this.config.baseUrl}/chat/completions`);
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
      // 思考模式回传：DeepSeek v4 要求上一轮 assistant 的 reasoning_content 原样带回，
      // 缺失/空串占位缺失均 400；非思考对话不注入该字段（端点兼容）。
      if (message.role === 'assistant' && (message.thinking?.text ?? message.reasoningContent) !== undefined) {
        wire.reasoning_content = message.thinking?.text ?? message.reasoningContent;
      } else if (thinking && message.role === 'assistant') {
        // 思考模式激活后，缺推理的 assistant 一律补空串占位（三类形态均实测 200）。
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
        parts.push({ type: 'text', text: `[图片不可用] 文件内容已不可读，请让用户重新附加。` });
        continue;
      }
      parts.push({
        type: 'image_url',
        image_url: {
          url:
            image.url ??
            `data:${image.mediaType ?? 'application/octet-stream'};base64,${image.data}`,
        },
      });
    }
    for (const file of imageFiles) {
      if (file.url === undefined && file.data === undefined) {
        parts.push({
          type: 'text',
          text: `[附件不可用] ${String(file.name)}（${String(file.mediaType)}）：文件内容已不可读，请让用户重新附加。`,
        });
        continue;
      }
      parts.push({
        type: 'image_url',
        image_url: {
          url: file.url ?? `data:${file.mediaType};base64,${file.data}`,
        },
      });
    }
    // 非图片文件无法作为视觉输入，注入文件名 + MIME 的文本说明保上下文完整。
    for (const file of textFiles) {
      parts.push({ type: 'text', text: `[附件] ${String(file.name)}（${String(file.mediaType)}）` });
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
   * @param body wire 层 JSON 响应（`generate` 已保证 `choices` 非空且元素为对象）。
   * @param text 响应体原始文本（工具调用形状畸形时的错误摘要，R4/p21-3）。
   * @returns 统一模型输出（取首个 choice 的消息内容；含提示缓存命中量）。
   */
  private parseOutput(body: ChatCompletionResponse, text: string): ModelOutput {
    // `choices` 的非空与元素形状由 ModelResponseShape 在 generate 入口断言，故这里不再兜底。
    const choice = body.choices[0];
    const message = choice.message;
    const output: {
      reasoning?: string;
      thinking?: { text?: string };
      text?: string;
      toolCalls?: readonly ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    // LR-01：保留结束原因（`length` 是截断信号，上层据此续写；旧端点缺字段则不写）。
    if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
      // 非空输入时 normalize 必返回 string（未知值原样保留），此处仅为收窄类型。
      output.finishReason = ModelFinishReasons.normalize(choice.finish_reason) as string;
    }
    if (message.reasoning_content !== undefined && message.reasoning_content !== '') {
      output.reasoning = message.reasoning_content;
      output.thinking = { text: message.reasoning_content };
    }
    if (message.content !== undefined && message.content !== null && message.content !== '') {
      output.text = message.content;
    }
    // R4/p21-3：`tool_calls[]` 的元素形状先过守卫（缺 `function` / 元素非对象 ⇒ 结构化
    // 不可重试错误），再逐条解析——旧实现在这里直接 `call.function.arguments` 抛裸 TypeError。
    const toolCallEntries = ModelResponseShape.toolCallEntriesOf(
      message.tool_calls,
      `OpenAI 兼容`,
      text,
    );
    if (toolCallEntries.length > 0) {
      output.toolCalls = toolCallEntries.map((entry) => this.parseToolCall(entry, text));
    }
    // #S29 用量：OpenAI 兼容端点返回 usage.prompt_tokens / completion_tokens / total_tokens。
    // 另取提示缓存命中量（OpenAI `prompt_tokens_details.cached_tokens` 或 DeepSeek
    // wire 计数字段经 `TokenCount.of` 收窄（缺字段/NaN 记 0），避免畸形 usage 让预算累计变 NaN；
    // 但「全缺」不得伪造全 0 用量（见 usageOf）。
    const usage = this.usageOf(body.usage);
    if (usage !== undefined) output.usage = usage;
    return output;
  }

  /** The total cannot be lower than the provider's known input and output counts. */
  private usageOf(usage: ChatCompletionResponse['usage']): ModelUsage | undefined {
    if (usage == null) return undefined;
    // 判据收口在 `TokenCount.usageOf`（单一真源）：prompt 或 completion 缺一侧即整条不可用，
    // 交给 BudgetedModel 的本地估算兜底——缺侧记 0 会让成本账本按 $0 计费、硬熔断永不触发。
    return TokenCount.usageOf(
      usage.prompt_tokens,
      usage.completion_tokens,
      usage.total_tokens,
      this.promptCache.readOpenAiCompatible(usage),
    );
  }

  /** 解析单个工具调用。
   * @param entry wire 层工具调用元素（已由形状守卫收窄为对象）。
   * @param text 响应体原始文本（错误摘要）。
   * @returns 统一工具调用引用（id/name/已解析参数对象）。
   */
  private parseToolCall(
    entry: Readonly<Record<string, unknown>>,
    text: string,
  ): ModelToolCallRef {
    const fn = ModelResponseShape.functionOf(entry, `OpenAI 兼容`, text);
    // R3-U3：参数按 wire 原值统一窄化（缺省/空串 ⇒ `{}`，对象原样，字符串走解析）。
    const parsed = ToolArgumentParser.parseWireArguments(fn.args);
    const rawId = entry['id'];
    return {
      // 2026-11-12 审计（M51）：非流路径此前原样透传缺失 id（undefined）——流路径合成、
      // 非流路径不合成是同适配器两条路径的双标；统一走分配器。
      id: typeof rawId === 'string' && rawId !== '' ? rawId : this.toolIds.alloc('openai-tool'),
      name: fn.name,
      arguments: parsed.arguments,
      ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
      ...(parsed.repaired === true ? { repaired: true } : {}),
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
    const json = SseFrames.parse(data, `OpenAI 兼容`) as ChatCompletionChunk & {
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
      // 只有能解析出完整用量时才覆盖：部分网关会在完整 usage 帧之后再发一帧
      // 只带 total_tokens 的 usage，`usageOf` 对缺侧返回 undefined——无条件覆盖会把
      // 已拿到的真实 prompt/completion 抹掉，成本护栏只能按本地估算（系统性偏低）。
      const next = this.usageOf(json.usage);
      if (next !== undefined) state.usage = next;
    }
    const delta = json.choices?.[0]?.delta;
    const finishReason = json.choices?.[0]?.finish_reason;
    if (typeof finishReason === 'string' && finishReason !== '') {
      state.finishReason = ModelFinishReasons.normalize(finishReason);
    }
    // 流中错误负载（2026-10-03 修，审计 D3）：`{"error":{…}}` 形式的帧此前因取不到
    // `choices[0].delta` 被静默忽略（error 帧根本没有 choices，直接读 choices[0] 还会
    // TypeError）。保留结构化错误，只再读取计费尾帧，不再转发文本或工具。
    if (typeof json.error === 'object' && json.error !== null) {
      state.error ??= ModelHttpErrors.streamError(
        `OpenAI 兼容端点`,
        json.error.code ?? json.error.type ?? 'unknown',
        json.error.message ?? '',
        state.usage,
      );
    }
    if (state.error !== undefined) return;
    // #B3 工具调用参数渐进增量（OpenAI 把参数拆成多个 arguments 片段推送）。
    // 2026-11-08 审计 P0-4：槽位不再硬编码 `tc.index ?? 0`。端点省略 index 时把**两条不同
    // 调用**（各自带 id/name）全塞进 0 号块，后到者覆盖 id/name、arguments 被拼成非法 JSON
    // ⇒ 两个工具调用塌成一个且不可执行。槽位判定见 `toolSlotOf`（index > id > 末块续传）。
    if (delta?.tool_calls !== undefined) {
      // R4/p21-3：流式增量的 `tool_calls[]` 元素同样先过形状守卫（非对象元素会让后面的
      // `tc.index` / `tc.function?.name` 抛裸 TypeError，且流会以「未处理异常」形式中断）。
      for (const entry of ModelResponseShape.toolCallEntriesOf(delta.tool_calls, `OpenAI 兼容`, data)) {
        const tc = entry as unknown as WireStreamToolCall;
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

import type { ToolStreamBlock } from "./openAiCompatibleModel/toolStreamBlock.ts";
import type { ChatCompletionChunk } from "./openAiCompatibleModel/chatCompletionChunk.ts";
import type { WireStreamToolCall } from "./openAiCompatibleModel/wireStreamToolCall.ts";
import type { ChatCompletionResponse } from "./openAiCompatibleModel/chatCompletionResponse.ts";
