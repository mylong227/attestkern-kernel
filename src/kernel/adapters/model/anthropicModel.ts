import { ModelEndpointGuard } from './modelEndpointGuard.ts';
import type {
ModelOutput,
ModelPort,
ModelRequest,
ModelResponseFormat,
ModelToolCallRef,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { ModelFinishReasons } from '../../../foundation/modelFinishReasons.ts';
import { AnthropicWireMapper } from './anthropicWireMapper.ts';
import type { AnthropicModelConfig } from "./anthropicModel/anthropicModelConfig.ts";
import type { AnthropicResponse } from "./anthropicModel/anthropicResponse.ts";
import { AnthropicThinking } from './anthropicThinking.ts';
import {
AnthropicUsage,
type AnthropicUsageState
} from './anthropicUsage.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
import { ModelRequestGuard } from './modelRequestGuard.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import { PromptCacheUsageReader } from './promptCacheUsageReader.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import { SseFrames } from './sseFrames.ts';
import { sseParser } from './sseParser.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';
export type { AnthropicModelConfig } from "./anthropicModel/anthropicModelConfig.ts";

/** Anthropic Messages API 适配器（真实第二协议）。 */
export class AnthropicModel implements ModelPort {
  /** 适配器名（端口契约），取配置的模型标识（config.model）。 */
  public readonly name: string;
  /** 提示缓存读取器：Anthropic 用 `cache_read_input_tokens` 表达命中。 */
  private readonly promptCache = new PromptCacheUsageReader();
  /** 请求空闲超时装配器（S2）：裸 fetch 在服务端不回包时会永不 settle ⇒ 必须收敛为有界等待。 */
  private readonly guard: ModelRequestGuard;
  /** 端点漏发 content_block.id 时的合成 id 分配器（M51 单一真源，实例级单调）。 */
  private readonly toolIds = new ToolCallIdAllocator();
  /** 请求体与 wire block 映射器（纯协议 codec）。 */
  private readonly wire: AnthropicWireMapper;

  public constructor(
    /** 适配器配置：端点、密钥、模型标识与输出上限。 */
    private readonly config: AnthropicModelConfig,
  ) {
    this.name = config.model;
    this.guard = new ModelRequestGuard(config.requestTimeoutMs);
    this.wire = new AnthropicWireMapper(config);
  }

  /** 生成响应：统一输出（文本/工具/合成用量）；非 2xx 与畸形响应体都抛结构化错误。 */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      const response = await this.guard.dispatch(() => [this.endpoint(), this.wire.buildRequest(request, guard)]);
      // 响应头到达即算「有进展」：为紧随其后的响应体读取续期。
      guard?.touch();
      if (!response.ok) {
        // 2026-10-03 修（审计 D1）：裸 `Error` 无 status/retryable 字段，429/5xx 永不重试。
        throw await ModelHttpErrors.from(response, `Anthropic 请求失败`, request);
      }
      const payload = await ModelResponseShape.read(response, 'Anthropic', {
        timedOutOf: () => guard?.timedOut === true,
      });
      ModelResponseShape.requireArrayField(payload.body, 'content', 'Anthropic', payload.text);
      return this.parseOutput(payload.body as AnthropicResponse, request.responseFormat);
    } catch (error) {
      throw this.guard.wrap(error, guard, `Anthropic 模型请求`);
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成（SSE）：文本/推理/工具增量实时推送，用量由 message_start/message_delta 累积；
   *  失败路径同样携带已累积 usage。 */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      return await this.streamRequest(request, callbacks, guard);
    } catch (error) {
      throw this.guard.wrap(error, guard, `Anthropic 模型流式请求`);
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成主体（守卫生命周期由 `stream` 掌管）。 */
  private async streamRequest(
    request: ModelRequest,
    callbacks: StreamCallbacks,
    guard: RequestStallGuard | undefined,
  ): Promise<ModelOutput> {
    const response = await this.guard.dispatch(() => [this.endpoint(), this.wire.buildRequest(request, guard)]);
    guard?.touch();
    if (!response.ok) {
      // 2026-10-03 修（审计 D1）：同 generate 路径，结构化错误让 429/5xx 可重试。
      throw await ModelHttpErrors.from(response, `Anthropic 流式请求失败`);
    }
    const body = response.body;
    if (body === null) {
      return this.generate(request);
    }
    const chunks: string[] = [];
    const reasoningChunks: string[] = [];
    const toolBlocks: {
      index: number;
      id?: string | undefined;
      name?: string | undefined;
      partial: string;
    }[] = [];
    // 流式用量累积：message_start 给 input/cache 三段，message_delta 给 output，
    // 与 generate 路径同口径合成 ModelUsage（此前流式路径完全丢弃用量，成本护栏看不到 Anthropic 消耗）。
    const usageState: AnthropicUsageState = {};
    // 完成性判据（2026-11-07 审计 P0）：Anthropic 以 `message_stop` 收尾；EOF 前没见过它，
    // 且也没拿到 `stop_reason` ⇒ 连接被中途切断，半截工具参数不得当成功。
    let sawTerminal = false;
    try {
      await sseParser.read(body, (event) => {
        // 每个 SSE 事件块都算「有进展」：只要流持续吐字，长响应就不会被空闲超时误杀。
        guard?.touch();
        // EX-01 迟到分片：message_stop 之后的事件不投递、不入状态。
        if (sawTerminal) return;
        sawTerminal =
          this.handleEvent(event.data, callbacks, chunks, toolBlocks, usageState, reasoningChunks) ||
          sawTerminal;
      });
      StreamCompleteness.assertComplete(
        {
          terminal: sawTerminal,
          finishReason:
            typeof usageState.stop_reason === 'string' ? usageState.stop_reason : undefined,
        },
        'Anthropic',
      );
    } catch (error) {
      // 失败路径同样入账：message_start 已给 input/cache 用量，丢弃会让成本账本偏低。
      const usage = AnthropicUsage.toModelUsage(usageState, this.promptCache.readAnthropic(usageState));
      const wrapped = this.guard.wrap(error, guard, `Anthropic 模型流式请求`);
      // R4/p21-2：取消同样保留已发生用量（旧实现把裸 AbortError 直接上抛，用量整条丢失）。
      throw CancelledModelCallError.attach(wrapped, request.signal, usage);
    }
    const usage = AnthropicUsage.toModelUsage(
      usageState,
      this.promptCache.readAnthropic(usageState),
    );
    const finishReason =
      typeof usageState.stop_reason === 'string' ? usageState.stop_reason : undefined;
    // 2026-10-21 修（P0）：此前只返回 text/usage，累了一路的 `toolBlocks` 被整段丢弃 ⇒
    // 默认装配 live 非空时 StepRunner 必走 stream，Claude 永远只出文本、不调工具。
    const streamed = this.toolCallsOfStream(toolBlocks, request.responseFormat);
    const reasoning = reasoningChunks.join('');
    // 2026-11-08 审计 P2-9：空文本与 OpenAI 兼容通路对齐——没有文本增量时**省略 text**
    // 而不是给 `''`。两者在下游 `??`/`!== undefined` 判据下语义不同（`''` 会被当成
    // 「模型确实回了空串」并覆盖兜底文案）。
    const text = `${chunks.join('')}${streamed.structuredText}`;
    const thinkingOut = {
      ...(reasoning !== '' ? { text: reasoning } : {}),
      ...(usageState.signature !== undefined && usageState.signature !== ''
        ? { signature: usageState.signature }
        : {}),
    };
    const output: ModelOutput = {
      ...(text !== '' ? { text } : {}),
      ...(reasoning !== '' ? { reasoning } : {}),
      ...(Object.keys(thinkingOut).length > 0 ? { thinking: thinkingOut } : {}),
      ...(usageState.signature !== undefined && usageState.signature !== ''
        ? { reasoningSignature: usageState.signature }
        : {}),
      ...(streamed.toolCalls.length > 0 ? { toolCalls: streamed.toolCalls } : {}),
      ...(usage !== undefined ? { usage } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
    };
    return output;
  }

  /**
   * 把流式累积的工具块转成统一工具调用；结构化输出的**强制工具**单独还原为文本。
   *
   * 与非流式 `parseOutput` 同一口径：强制工具（`structured_output` / schema 名）不是
   * 用户工具调用，必须从 `toolCalls` 剔除并把它的 JSON 作为正文返回，否则 harness 会去
   * 执行一个不存在的工具，而调用方永远拿不到结构化文本。
   * @param blocks 流式累积的工具块。
   * @param format 本次请求的结构化输出意图。
   * @returns `toolCalls` 与强制工具还原出的结构化文本（无则为空串）。
   */
  private toolCallsOfStream(
    blocks: readonly {
      index: number;
      id?: string | undefined;
      name?: string | undefined;
      partial: string;
    }[],
    format: ModelResponseFormat | undefined,
  ): { toolCalls: ModelToolCallRef[]; structuredText: string } {
    const forced = ModelResponseFormats.toAnthropicForcedTool(format);
    const forcedName = forced === undefined ? undefined : String(forced.tool['name']);
    let structuredText = '';
    const toolCalls: ModelToolCallRef[] = [];
    for (const block of blocks) {
      // 2026-11-08 审计 P1-5：旧条件 `id === undefined || name === undefined ⇒ continue`
      // 会在端点漏发 `content_block.id` 时**整条丢弃**工具调用（OpenAI 通路早已合成
      // `stream-tool-${index}`）。name 才是工具能否执行的关键；id 缺失时按块序合成确定性
      // id（与 tool_result 配对），只有 name 也缺失（真正无法执行）才跳过。
      if (block.name === undefined) continue;
      // 2026-11-12 审计（M51）：id 缺失时改走 ToolCallIdAllocator 实例级单调分配——
      // 旧方案按**每响应**的块序合成（`anthropic-tool-1` 每次响应复现），第二步撞
      // 会话级单次授权台账 duplicate（OpenAI 通路 2026-11-11 已修同型）。
      const id = block.id ?? this.toolIds.alloc('anthropic-tool');
      const parsed = ToolArgumentParser.parseDetailed(block.partial);
      if (forcedName !== undefined && block.name === forcedName) {
        structuredText += JSON.stringify(parsed.arguments);
        continue;
      }
      toolCalls.push({
        id,
        name: block.name,
        arguments: parsed.arguments,
        ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
        ...(parsed.repaired === true ? { repaired: true } : {}),
      });
    }
    return { toolCalls, structuredText };
  }

  /** 构造端点。
   * @returns Messages API 完整 URL（baseUrl 追加 /v1/messages）。
   */
  private endpoint(): string {
    return ModelEndpointGuard.assert(`${this.config.baseUrl}/v1/messages`);
  }

  /** 解析响应。
   * @param body wire 层 JSON 响应。
   * @param format 本次请求的结构化输出意图（用于把**强制工具**的 `input` 转回文本内容）。
   * @returns 统一模型输出：text 块拼接、tool_use 块转工具调用引用、usage 按缓存口径合成；
   *          各段为空/缺失时对应字段不出现在输出中。
   */
  private parseOutput(body: AnthropicResponse, format?: ModelResponseFormat): ModelOutput {
    const text = body.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    // 结构化输出（2026-10-11）：Anthropic 侧我们**自己注入**了强制工具（见 wireBody）——
    // 那条 tool_use 不是用户工具调用，必须转成 JSON 文本内容并**从 toolCalls 里剔除**：
    // 否则 harness 会去执行一个名叫 `structured_output` / schema 名的"工具"（不存在 ⇒ 失败），
    // 而调用方想要的结构化文本永远拿不到。
    const forced = ModelResponseFormats.toAnthropicForcedTool(format);
    const forcedName = forced === undefined ? undefined : String(forced.tool['name']);
    const forcedBlock =
      forcedName === undefined
        ? undefined
        : body.content.find(
            (block): block is ToolUseBlock =>
              block.type === 'tool_use' && block.name === forcedName,
          );
    const structuredText = forcedBlock === undefined ? '' : JSON.stringify(forcedBlock.input ?? {});
    const toolCalls = body.content
      .filter(
        (block): block is ToolUseBlock =>
          block.type === 'tool_use' && !(forcedName !== undefined && block.name === forcedName),
      )
      .map((block) => ({
        id: block.id,
        name: block.name,
        // 2026-11-07 审计 P1-40：`input` 是 wire 层的 unknown，旧实现直接 `as` 收窄，
        // null/数组会一路直达执行器。非对象入参如实标 parseError，交给执行器 fail-closed。
        ...AnthropicWireMapper.toolInputOf(block.input),
      }));
    const usage = AnthropicUsage.toModelUsage(
      body.usage,
      this.promptCache.readAnthropic(body.usage),
    );
    // 扩展思考：thinking 块只入 reasoning（不进正文），signature 供下一轮原样回传。
    const thinking = AnthropicThinking.parse(body.content);
    const output: {
      text?: string;
      reasoning?: string;
      reasoningSignature?: string;
      thinking?: { text?: string; signature?: string };
      toolCalls?: readonly ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    // LR-01：Anthropic 用 `stop_reason`（`max_tokens` 即截断）表达结束原因；保留给恢复层。
    // 2026-10-21：必须**归一化**为统一值（`max_tokens` → `length`），否则 StepRunner 的
    // 截断续写只认 `length`，会把 Anthropic 的半截输出当成正常完成。
    if (typeof body.stop_reason === 'string' && body.stop_reason !== '') {
      // 非空输入时 normalize 必返回 string（未知值原样保留），此处仅为收窄类型。
      output.finishReason = ModelFinishReasons.normalize(body.stop_reason) as string;
    }
    const mergedText = `${text}${structuredText}`;
    if (mergedText !== '') {
      output.text = mergedText;
    }
    if (thinking.thinking !== undefined && thinking.thinking !== '') {
      output.thinking = {
        text: thinking.thinking,
        ...(thinking.signature !== undefined ? { signature: thinking.signature } : {}),
      };
    } else if (thinking.signature !== undefined) {
      output.thinking = { signature: thinking.signature };
    }
    if (thinking.thinking !== undefined) {
      output.reasoning = thinking.thinking;
    }
    if (thinking.signature !== undefined) {
      output.reasoningSignature = thinking.signature;
    }
    if (toolCalls.length > 0) {
      output.toolCalls = toolCalls;
    }
    if (usage !== undefined) {
      output.usage = usage;
    }
    return output;
  }

  /** 处理流式事件。
   * @param data SSE 已分帧的事件 data 负载（JSON 文本；[DONE] 直接忽略）。
   * @param callbacks 流式回调集合：text_delta 经 onText、工具块开始/参数增量经 onToolInput 推出。
   * @param chunks 跨事件累积的文本增量（就地追加）。
   * @param toolBlocks 跨事件累积的工具调用块（按流中顺序入栈，就地更新 partial）。
   * @param usageState 跨事件累积的用量状态（经 observeUsage 原地覆盖写）。
   
   * @returns 本帧是否为协议级终止标记（`message_stop`）——供完成性判定使用。
   */
  private handleEvent(
    data: string,
    callbacks: StreamCallbacks,
    chunks: string[],
    toolBlocks: {
      index: number;
      id?: string | undefined;
      name?: string | undefined;
      partial: string;
    }[],
    usageState: AnthropicUsageState,
    reasoningChunks: string[],
  ): boolean {
    if (data === '[DONE]') {
      return false;
    }
    const json = SseFrames.parse(data, 'Anthropic') as AnthropicStreamEvent;
    // 流中 error 事件（2026-10-03 修，审计 D3）：Anthropic 规范允许流中途发
    // `event: error`（如 overloaded_error）；旧实现只处理 content_block 两类事件，
    // 错误负载被静默丢弃 ⇒ 半截文本/半截工具参数被当成成功输出。
    if (json.type === 'error') {
      throw ModelHttpErrors.streamError(
        'Anthropic',
        json.error?.type ?? 'unknown',
        json.error?.message ?? '',
      );
    }
    AnthropicUsage.observe(json, usageState);
    // LR-01：`message_delta` 的 stop_reason 是流式结束原因（max_tokens = 截断）。
    if (json.type === 'message_delta' && typeof json.delta?.stop_reason === 'string') {
      usageState.stop_reason = ModelFinishReasons.normalize(json.delta.stop_reason);
    }
    // #B3 工具调用开始：记录 id/name，先推一次空增量（便于 UI 立即显示「调用中」）。
    if (json.type === 'content_block_start' && json.content_block?.type === 'tool_use') {
      const index = json.index ?? toolBlocks.length;
      toolBlocks.push({
        index,
        id: json.content_block.id,
        name: json.content_block.name,
        partial: '',
      });
      callbacks.onToolInput?.({
        id: json.content_block.id,
        name: json.content_block.name,
        partialJson: '',
      });
      return false;
    }
    // #B3 工具参数渐进增量（Anthropic 的 content_block.index 未必从 0 连续，
    // 工具块在流中顺序出现，故取最后入栈的块即可正确累积）。
    if (json.type === 'content_block_delta' && json.delta?.type === 'input_json_delta') {
      const block = toolBlocks[toolBlocks.length - 1];
      if (block !== undefined) {
        block.partial += json.delta.partial_json ?? '';
        callbacks.onToolInput?.({ id: block.id, name: block.name, partialJson: block.partial });
      }
      return false;
    }
    if (json.type === 'content_block_delta' && json.delta?.type === 'text_delta') {
      const text = json.delta?.text ?? '';
      callbacks.onText(text);
      chunks.push(text);
      return false;
    }
    // 扩展思考（thinking）：只收集、不进正文；随输出 `reasoning` 回传，UI/日志可见。
    // Anthropic 的 signature 也需回传才能续接 thinking 块，但当前端口没有签名字段，
    // 故这里只保留文本（工具轮里的思考块回传属后续能力，见端口 ModelMessage.reasoningContent）。
    if (json.type === 'content_block_delta' && json.delta?.type === 'signature_delta') {
      const signature = json.delta.signature ?? '';
      if (signature !== '') usageState.signature = signature;
      return false;
    }
    if (json.type === 'content_block_delta' && json.delta?.type === 'thinking_delta') {
      const thinking = json.delta.thinking ?? '';
      if (thinking !== '') reasoningChunks.push(thinking);
    }
    return json.type === 'message_stop';
  }
}

import type { ToolUseBlock } from "./anthropicModel/toolUseBlock.ts";

import type { AnthropicStreamEvent } from "./anthropicModel/anthropicStreamEvent.ts";
