import { ModelEndpointGuard } from './modelEndpointGuard.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import type {
ImageContent,
ModelMessage,
ModelOutput,
ModelPort,
ModelRequest,
ModelToolCallRef,
ModelToolSpec,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { log } from '../../util/logger.ts';
import { ModelFinishReasons } from '../../util/modelFinishReasons.ts';
import { TokenCount } from '../../util/tokenCount.ts';
import type { LlamaCppConfig } from "./llamaCppModel/llamaCppConfig.ts";
import type { OllamaChatResponse } from "./llamaCppModel/ollamaChatResponse.ts";
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ModelRequestGuard } from './modelRequestGuard.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import { RequestStallGuard } from './requestStallGuard.ts';
import { SseFrames } from './sseFrames.ts';
import { SseParser } from './sseParser.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { ToolArgumentParser } from './toolArgumentParser.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';
export type { LlamaCppConfig } from "./llamaCppModel/llamaCppConfig.ts";

/** 本地模型（Ollama / llama.cpp 原生 `/api/chat`）适配器。 */
export class LlamaCppModel implements ModelPort {
  /** 流式工具槽位上界（2026-11-10 内存审计）：wire 的 index 不可信，不得直接撑大数组。 */
  private static readonly MAX_TOOL_SLOTS = 64;

  /** 适配器名（端口契约），取配置的模型标识（config.model）。 */
  public readonly name: string;
  /** 适配器配置：本地服务基址、模型名与可选鉴权。 */
  private readonly config: LlamaCppConfig;
  /** 请求空闲超时装配器（S2）：本地服务卡死时裸 fetch 会永不 settle ⇒ 必须收敛为有界等待。 */
  private readonly guard: ModelRequestGuard;
  /** Ollama 原生不返回 id——合成 id 分配器（M51 单一真源，实例级单调）。 */
  private readonly toolIds = new ToolCallIdAllocator();

  public constructor(config: LlamaCppConfig) {
    this.config = config;
    this.name = config.model;
    this.guard = new ModelRequestGuard(config.requestTimeoutMs);
  }

  /** 非流式生成。
   * @param request 模型请求（消息与工具规格）。
   * @returns 解析后的统一输出（文本、工具调用与 token 用量）；非 2xx 时抛出结构化模型调用错误
   *          （由 `ModelHttpErrors.from` 构造，与其它协议共用同一套状态码分类与 `Retry-After` 解析）；
   *          2xx 但响应体畸形/缺失 `message` 对象时抛结构化 ModelCallError
   *          （2026-11-08 审计 P0-1：旧实现缺 message 时静默返回空 `{}` 成功）。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      const response = await fetch(
        ModelEndpointGuard.assert(`${this.config.baseUrl}/api/chat`),
        this.buildRequest(request, false, guard),
      );
      guard?.touch();
      if (!response.ok) {
        throw await ModelHttpErrors.from(response, `本地模型请求失败`, request);
      }
      const payload = await ModelResponseShape.read(response, 'Ollama', {
        timedOutOf: () => guard?.timedOut === true,
      });
      ModelResponseShape.requireObjectField(payload.body, 'message', 'Ollama', payload.text);
      return this.parseOutput(payload.body as OllamaChatResponse, payload.text);
    } catch (error) {
      throw this.guard.wrap(error, guard, `本地模型请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成：Ollama 以换行分隔的 JSON 对象（NDJSON）推送，末条 done:true 收尾。
   * @param request 模型请求（消息与工具规格）。
   * @param callbacks 流式回调集合：文本增量实时推送；工具调用去重合入后不逐段回调。
   * @returns 流结束后的完整输出：文本按增量顺序拼接，工具调用跨片段合并（**有 index 按槽位分桶、
   *          字符串参数按片段累积到流末再解析**，无 index 时按函数名合并——详见 `mergeToolCalls`），
   *          id 逐条唯一；usage 取最后一个含计数字段的片段。响应体缺失时降级为非流式 generate；
   *          末尾无换行的残余 JSON 片段尽力解析，非法则忽略；非 2xx 时抛出结构化错误。
   */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    const seen: { usage?: ModelUsage | undefined } = {};
    try {
      return await this.streamRequest(request, callbacks, guard, seen);
    } catch (error) {
      // 失败路径同样入账：已解析出的 usage 真实产生，丢弃会让成本账本偏低。
      const wrapped = this.guard.wrap(error, guard, `本地模型流式请求`);
      // R4/p21-2：取消同样保留已发生用量（旧实现上抛裸 AbortError，整条 usage 丢失）。
      throw CancelledModelCallError.attach(wrapped, request.signal, seen.usage);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成主体（守卫生命周期由 `stream` 掌管）。 */
  private async streamRequest(
    request: ModelRequest,
    callbacks: StreamCallbacks,
    guard: RequestStallGuard | undefined,
    seen?: { usage?: ModelUsage | undefined },
  ): Promise<ModelOutput> {
    const response = await fetch(
      ModelEndpointGuard.assert(`${this.config.baseUrl}/api/chat`),
      this.buildRequest(request, true, guard),
    );
    guard?.touch();
    if (!response.ok) {
      throw await ModelHttpErrors.from(response, `本地模型流式请求失败`);
    }
    const body = response.body;
    if (body === null) {
      return this.generate(request);
    }
    const chunks: string[] = [];
    const toolCalls: PipelineToolCall[] = [];
    let usage: ModelUsage | undefined;
    let doneReason: string | undefined;
    // 完成性标记（2026-11-07 审计 P0）：Ollama 以 `done:true` 收尾；EOF 前没见过它，
    // 且也没有 done_reason ⇒ 连接被切断，半截工具参数不得当成功。
    let sawDone = false;
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const piece of body) {
      guard?.touch();
      buffer += decoder.decode(piece, { stream: true });
      // 行缓冲上限（2026-11-10 内存审计）：只有找到 `\n` 才切片，持续收到无换行字节时
      // 字符串会单调增长；对照 SSE 通路已有同口径 16 MiB 上限。
      if (buffer.length > SseParser.MAX_FRAME_BYTES) {
        throw new ModelCallError(
          `SSE ${`Ollama 行缓冲`}超过上限（${String(SseParser.MAX_FRAME_BYTES)} 字符），已中止流以防内存失控`,
          { retryable: false },
        );
      }
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line === '') {
          continue;
        }
        const obj = SseFrames.parse(line, 'Ollama') as OllamaChatStreamChunk;
        if (obj.message?.content !== undefined && obj.message.content !== '') {
          callbacks.onText(obj.message.content);
          chunks.push(obj.message.content);
        }
        if (obj.message?.tool_calls !== undefined) {
          // R4/p21-3：流式增量的 `tool_calls[]` 元素先过形状守卫（畸形帧 ⇒ 结构化错误，
          // 而不是在 `call.function.name` 上抛裸 TypeError）。
          this.mergeToolCalls(
            toolCalls,
            ModelResponseShape.toolCallEntriesOf(obj.message.tool_calls, 'Ollama', line),
            line,
          );
        }
        usage = this.usageFromChunk(obj, usage);
        if (seen !== undefined) seen.usage = usage;
        if (typeof obj.done_reason === 'string' && obj.done_reason !== '') {
          doneReason = obj.done_reason;
        }
        if (obj.done === true) {
          sawDone = true;
          // 2026-11-12 审计 P2（M51）：`done:true` 只 break 了内层行循环——外层
          // `for await` 继续消费/解析后续块：done 后的帧被并进文本/工具/usage；
          // keepalive 非法行抛错丢掉已完成的响应；服务器保持连接时 5 分钟 stall guard
          // 把完整输出扔掉并触发重发。到 done 即终止外层消费并取消流。
          break;
        }
      }
      if (sawDone) {
        // 先 break 出 `for await`：迭代器会在退出时释放读锁，之后才能 cancel。
        // 旧实现在循环体内直接 `await body.cancel()` —— 此时流仍被迭代器锁定，
        // 规范要求 reject（`TypeError: ReadableStream is locked`），于是每个正常
        // 收尾的流式响应都被当成模型失败。
        break;
      }
    }
    if (sawDone) {
      // 显式释放底层流：连接不必等服务器自己关（此时已解锁；已关闭时 cancel 幂等）。
      await body.cancel().catch(() => undefined);
    }
    const tail = buffer.trim();
    usage = this.consumeTail(tail, callbacks, chunks, toolCalls, usage);
    if (seen !== undefined) seen.usage = usage;
    StreamCompleteness.assertComplete({ terminal: sawDone, finishReason: doneReason }, 'Ollama');
    const output: {
      text?: string;
      toolCalls?: ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    // 2026-11-08 审计 P2-9：无文本增量时**省略 text**（与 OpenAI 兼容通路一致），不再回传
    // `text: ''`——空串在下游会被当成「模型确实回了空串」而不是「本通路没有文本」。
    const text = chunks.join('');
    if (text !== '') {
      output.text = text;
    }
    const finalized = this.finalizeToolCalls(toolCalls);
    if (finalized.length > 0) {
      output.toolCalls = finalized;
    }
    if (usage !== undefined) {
      output.usage = usage;
    }
    if (doneReason !== undefined) {
      // doneReason 只会在非空 wire 值上赋值；normalize 对非空输入必返回 string。
      output.finishReason = ModelFinishReasons.normalize(doneReason) as string;
    }
    return output;
  }

  /**
   * 处理流末尾未以换行刷新的残余 JSON 片段。
   * @param tail 残余文本。
   * @param callbacks 流式回调。
   * @param chunks 文本累积。
   * @param toolCalls 工具调用累积。
   * @param usage 当前用量。
   * @returns 更新后的用量。
   */
  private consumeTail(
    tail: string,
    callbacks: StreamCallbacks,
    chunks: string[],
    toolCalls: PipelineToolCall[],
    usage: ModelUsage | undefined,
  ): ModelUsage | undefined {
    if (tail === '') return usage;
    let obj: OllamaChatStreamChunk;
    try {
      obj = JSON.parse(tail) as OllamaChatStreamChunk;
    } catch {
      // 截断片段忽略（只吞 JSON 解析失败；形状守卫的拒绝必须上抛，R4/p21-3）。
      return usage;
    }
    if (obj.message?.content !== undefined && obj.message.content !== '') {
      callbacks.onText(obj.message.content);
      chunks.push(obj.message.content);
    }
    if (obj.message?.tool_calls !== undefined) {
      this.mergeToolCalls(
        toolCalls,
        ModelResponseShape.toolCallEntriesOf(obj.message.tool_calls, 'Ollama', tail),
        tail,
      );
    }
    return this.usageFromChunk(obj, usage);
  }

  /** 构造请求体。
   *
   * 消息按 Ollama `/api/chat` 的 message 契约序列化（见 {@link LlamaCppModel.toOllamaMessages}）：
   * **不再只透传 `role` + `content`**——那样会把 assistant 的 `tool_calls` 与工具结果的
   * `tool_name` 全部丢掉，使原生多轮工具对话在这一适配器上不成立（模型看不到自己调用过什么、
   * 也看不到结果对应的工具）。
   * @param request 模型请求，提供消息与工具规格。
   * @param stream true 表示 NDJSON 流式响应，false 表示一次性 JSON 响应。
   * @param guard 本次请求的空闲超时守卫（可选）；给出时以其组合信号作为 fetch signal。
   * @returns 可直接交给 fetch 的 RequestInit（POST、JSON 请求体；配置了 apiKey 时附 Bearer 头，
   *          signal 存在时透传以支持取消）。
   */
  private buildRequest(
    request: ModelRequest,
    stream: boolean,
    guard?: RequestStallGuard,
  ): RequestInit {
    const tools =
      request.tools.length > 0 ? request.tools.map((tool) => this.toOllamaTool(tool)) : undefined;
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: this.toOllamaMessages(request.messages),
      stream,
    };
    if (tools !== undefined) {
      body.tools = tools;
    }
    // 结构化输出（2026-10-11）：Ollama（本通路的上游）用 `format` 字段承载 ——
    // 完整 JSON Schema 或字符串 `'json'`。纯文本 / 缺省时不发该字段（旧行为逐字不变）。
    // 推理强度（2026-10-11）：Ollama 的 HTTP 面只有布尔 `think` —— 此前本通路**完全忽略**该意图。
    const think = ModelReasoningEfforts.toOllama(request.reasoningEffort);
    if (think !== undefined) {
      Object.assign(body, think);
    }
    const format = ModelResponseFormats.toOllamaFormat(request.responseFormat);
    if (format !== undefined) {
      body.format = format;
    }
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.apiKey !== undefined) {
      headers['Authorization'] = `Bearer ${this.config.apiKey}`;
    }
    return {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      // V2：协作式取消——signal 存在时透传给 fetch，取消即中断在飞请求。
      // S2：改为守卫的组合信号（空闲超时 ∪ 调用方取消），二者任一触发都中断在飞请求。
      // 结构事实：守卫未定义 ⟺ 调用方没有 signal（ModelRequestGuard.open 的契约），
      // 因此这里不需要再回退 `request.signal`（该分支不可达）。
      ...(guard !== undefined ? { signal: guard.signal } : {}),
    };
  }

  /**
   * 把统一消息序列化为 Ollama `/api/chat` 的 message 对象（多轮工具对话的**请求侧**契约）。
   *
   * 依据 `ollama/docs/api.md`（"Generate a chat completion" 的 message 字段表，2026-10-03 取用）：
   *  - `role` / `content`（必填）；
   *  - `images`（可选）：**base64 列表**（不带 data URL 前缀）；
   *  - `tool_calls`（可选）：`[{ function: { name, arguments } }]`——`arguments` 是**对象**
   *    （与 OpenAI 的 JSON 字符串不同），且**没有 `id` 字段**（Ollama 原生不提供调用 id）；
   *  - `tool_name`（可选）：工具结果消息用它告诉模型「这条结果来自哪个工具」。
   *
   * **为什么 `tool_name` 要靠 id→名映射而不是解析 id 字符串**：本适配器合成的 id 形如
   * `name` / `name#2`，从字符串反解名字会在「工具名本身含 `#`」时解错。这里从同一请求的
   * assistant 消息里取精确对应（`toolCallId` → `name`），不猜。
   *
   * **诚实边界**：`http(s)://` / `file://` 形式的图片无法在不下载的前提下内联为 base64，
   * 故不发送（记 debug 日志并在此成文），而不是编一个 Ollama 不认的字段。
   * @param messages 统一消息列表（事件日志投影的产物）。
   * @returns 可直接放入 `body.messages` 的 wire 消息数组。
   */
  private toOllamaMessages(messages: readonly ModelMessage[]): readonly Record<string, unknown>[] {
    const nameById = LlamaCppModel.toolNamesById(messages);
    return messages.map((message) => {
      const wire: Record<string, unknown> = { role: message.role, content: message.content };
      const images = LlamaCppModel.base64Images(message.images);
      if (images.length > 0) {
        wire['images'] = images;
      }
      if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
        wire['tool_calls'] = message.toolCalls.map((call) => ({
          function: { name: call.name, arguments: call.arguments },
        }));
      }
      if (message.role === 'tool' && message.toolCallId !== undefined) {
        const name = nameById.get(message.toolCallId);
        if (name !== undefined) {
          wire['tool_name'] = name;
        }
      }
      return wire;
    });
  }

  /**
   * 从本请求的 assistant 消息里建「调用 id → 工具名」映射（供工具结果消息填 `tool_name`）。
   * @param messages 统一消息列表。
   * @returns id → 工具名（后出现的同 id 覆盖先前，与「最新一次调用」语义一致）。
   */
  private static toolNamesById(messages: readonly ModelMessage[]): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const message of messages) {
      for (const call of message.toolCalls ?? []) {
        out.set(call.id, call.name);
      }
    }
    return out;
  }

  /**
   * 取可用于 Ollama `images` 字段的 base64 载荷（剥掉 data URL 前缀）。
   * @param images 统一图像内容（`data` 或 `url` 二选一）。
   * @returns 纯 base64 字符串数组；不可内联的形式（http(s)/file URL、缺载荷）被跳过并记 debug。
   */
  private static base64Images(images: readonly ImageContent[] | undefined): string[] {
    const out: string[] = [];
    for (const image of images ?? []) {
      const inline = LlamaCppModel.inlineBase64(image);
      if (inline !== undefined) {
        out.push(inline);
        continue;
      }
      log.debug('model.ollama.image_skipped', {
        reason: `本地 /api/chat 只接受 base64；http(s)/file URL 需先下载为 base64`,
        mediaType: image.mediaType ?? '',
      });
    }
    return out;
  }

  /**
   * 把一个统一图像内容转成纯 base64（含 data URL 解包）。
   * @param image 统一图像内容。
   * @returns 纯 base64；无法在不下载的前提下内联时返回 undefined。
   */
  private static inlineBase64(image: ImageContent): string | undefined {
    const data = image.data;
    if (data !== undefined && data !== '') {
      return data.startsWith('data:') ? (data.split(',')[1] ?? undefined) : data;
    }
    const url = image.url;
    if (url !== undefined && url.startsWith('data:')) {
      return url.split(',')[1];
    }
    return undefined;
  }

  /** 工具转 Ollama 原生格式（与 OpenAI 一致，但参数对象原样下发）。
   * @param tool 统一工具规格。
   * @returns Ollama tools 数组元素（type=function 嵌套结构）。
   */
  private toOllamaTool(tool: ModelToolSpec): unknown {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    };
  }

  /** 把 Ollama 响应解析为统一输出。
   * @param body wire 层 JSON 响应。
   * @param text 响应体原始文本（工具调用形状畸形时的错误摘要，R4/p21-3）。
   * @returns 统一模型输出（文本、工具调用与用量）；用量由 prompt_eval_count / eval_count 合成，
   *          两字段任一侧未上报时不含 usage（R3-U8：不伪造 0）。
   */
  private parseOutput(body: OllamaChatResponse, text: string): ModelOutput {
    const output: {
      text?: string;
      toolCalls?: ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    const message = body.message;
    if (message?.content !== undefined && message.content !== '') {
      output.text = message.content;
    }
    // R4/p21-3：先守卫 `tool_calls[]` 元素形状（缺 `function`/元素非对象 ⇒ 结构化错误），
    // 再解析——旧实现在 `toToolCallRefs` 里直接 `call.function.name`，畸形响应抛裸 TypeError。
    const toolCallEntries = ModelResponseShape.toolCallEntriesOf(
      message?.tool_calls,
      'Ollama',
      text,
    );
    if (toolCallEntries.length > 0) {
      output.toolCalls = this.toToolCallRefs(toolCallEntries, text);
    }
    // Ollama 在响应末返回 prompt_eval_count / eval_count（token 用量）。
    // 2026-11-08 审计 P0-3：计数字段经 `TokenCount.of` 收窄——Ollama 旧版本/代理可能给
    // undefined / null / 字符串，直接相加会把成本预算污染成 NaN（硬熔断失效）。
    // R3-U8（P2）：**任一侧缺失按「未上报」处理**（不伪造 0）——缺侧记 0 会让成本账本按 $0
    // 计费、硬熔断永不触发，与 OpenAI 兼容/Responses/Gemini 的 `TokenCount.usageOf` 口径冲突。
    if (TokenCount.isCount(body.prompt_eval_count) && TokenCount.isCount(body.eval_count)) {
      const prompt = TokenCount.of(body.prompt_eval_count);
      const completion = TokenCount.of(body.eval_count);
      output.usage = {
        promptTokens: prompt,
        completionTokens: completion,
        totalTokens: prompt + completion,
      };
    }
    if (typeof body.done_reason === 'string' && body.done_reason !== '') {
      // 非空输入时 normalize 必返回 string（未知值原样保留），此处仅为收窄类型。
      output.finishReason = ModelFinishReasons.normalize(body.done_reason) as string;
    }
    return output;
  }

  /** 把 Ollama 工具调用统一为 ModelToolCallRef。
   *
   * `id` 必须**唯一**（配对 `tool_call` / `tool_result` 的键），而 Ollama 原生不返回 id，
   * 故按「函数名 + 第几次同名」合成：首个同名保持裸名（不改单调用场景的既有外观），
   * 后续同名加 `#n` 后缀。旧实现一律用函数名当 id ⇒ 同批两次 `read_file` 的调用与结果
   * 两两不可区分（2026-10-03 与流式合并同一批修复）。
   * @param entries wire 层工具调用元素（已由形状守卫收窄为对象）。
   * @param text 响应体原始文本（错误摘要）。
   * @returns 统一工具调用引用数组（id 唯一；字符串参数经解析，非法回退空对象）。
   */
  private toToolCallRefs(
    entries: readonly Readonly<Record<string, unknown>>[],
    text: string,
  ): ModelToolCallRef[] {
    return entries.map((entry) => {
      const fn = ModelResponseShape.functionOf(entry, 'Ollama', text);
      // R3-U3：参数按 wire 原值统一窄化（对象原样、字符串走解析、缺失 ⇒ `{}`）。
      const parsed = ToolArgumentParser.parseWireArguments(fn.args);
      // 2026-11-12 审计（M51）：id 改走 ToolCallIdAllocator 实例级单调分配——旧方案
      // 「首个同名保持裸名、后续 `name#n`」按**每响应**重置，第二步再用同工具必然
      // 撞会话级单次授权台账 duplicate（Ollama 原生不返回 id，这是主路径必踩）。
      return {
        id: this.toolIds.alloc('ollama-tool'),
        name: fn.name,
        arguments: parsed.arguments,
        ...(parsed.error !== undefined ? { parseError: parsed.error } : {}),
        ...(parsed.repaired === true ? { repaired: true } : {}),
      };
    });
  }

  /** 流式工具调用增量合入：有 index 按槽位分桶；无 index 只有**未解析参数的分片续传**才复用槽位。
   * @param target 已累积的调用列表（就地修改）。
   * @param entries 已过形状守卫的 wire 元素。
   * @param text 当前帧原文（错误摘要）。
   * @returns 无返回值。
   */
  private mergeToolCalls(
    target: PipelineToolCall[],
    entries: readonly Readonly<Record<string, unknown>>[],
    text: string,
  ): void {
    for (const entry of entries) {
      const fn = ModelResponseShape.functionOf(entry, 'Ollama', text);
      const call = entry as unknown as OllamaToolCall;
      // 2026-11-10 内存审计：index 被直接当数组下标，端点给巨大值时会把列表撑成稀疏长数组。
      const rawIndex = call.index;
      const slot =
        typeof rawIndex === 'number' &&
        Number.isInteger(rawIndex) &&
        rawIndex >= 0 &&
        rawIndex < LlamaCppModel.MAX_TOOL_SLOTS
          ? rawIndex
          : this.continuationSlotOf(target, fn.name, fn.args);
      const existing = target[slot];
      if (existing === undefined) {
        target[slot] = {
          // 2026-11-12 审计（M51）：id 走 ToolCallIdAllocator 实例级单调分配（旧方案
          // 同名计数在跨步场景复现同名裸 id，撞授权台账 duplicate）。
          id: this.toolIds.alloc('ollama-tool'),
          name: fn.name,
          arguments: {},
          ...(typeof fn.args === 'string'
            ? { partial: fn.args }
            : { arguments: LlamaCppModel.argumentsOfWire(fn.args) }),
        };
        continue;
      }
      existing.name = fn.name;
      if (typeof fn.args === 'string') {
        // 分片续传：累积原始文本，流结束时统一解析（逐片解析必然失败）。
        existing.partial = `${existing.partial ?? ''}${fn.args}`;
      } else {
        existing.arguments = LlamaCppModel.argumentsOfWire(fn.args);
      }
    }
  }

  /**
   * 非字符串 wire 参数的窄化（流式合入用）：对象原样，缺失/其它形态按空对象。
   * @param raw wire 层参数原值。
   * @returns 参数对象。
   */
  private static argumentsOfWire(raw: unknown): Record<string, unknown> {
    return ToolArgumentParser.parseWireArguments(raw).arguments;
  }

  /**
   * 无 `index` 时的槽位定位（2026-12-12 CR P2-8）。
   *
   * 旧实现按**函数名**合并：同一条消息里两个 `read_file` 并行调用（合法且常见）会被并成一条
   * ——对象形态后者静默覆盖前者，字符串形态拼成 `{…}{…}` 非法 JSON。现在只有「同名槽位仍在
   * 累积未解析文本」才视为分片续传，其余一律新开槽位。
   * @param target 已累积的调用列表。
   * @param call 当前增量调用。
   * @returns 复用的续传槽位下标；新调用返回列表长度。
   */
  private continuationSlotOf(
    target: readonly PipelineToolCall[],
    name: string,
    args: unknown,
  ): number {
    if (typeof args !== 'string') return target.length;
    for (let index = target.length - 1; index >= 0; index -= 1) {
      const slot = target[index];
      if (slot?.name === name && slot.partial !== undefined) return index;
    }
    return target.length;
  }

  /** 收尾：把分片累积的 arguments 解析成形（每个槽位只解析一次）。
   * @param target 已累积的调用列表（就地修改）。
   * @returns 去掉中间态后的统一工具调用数组。
   */
  private finalizeToolCalls(target: readonly PipelineToolCall[]): ModelToolCallRef[] {
    const out: ModelToolCallRef[] = [];
    for (const entry of target) {
      if (entry === undefined) {
        continue;
      }
      const parsed =
        entry.partial === undefined
          ? undefined
          : ToolArgumentParser.parseDetailed(entry.partial === '' ? '{}' : entry.partial);
      const args = parsed?.arguments ?? entry.arguments;
      out.push({
        id: entry.id,
        name: entry.name,
        arguments: args,
        ...(parsed?.error !== undefined ? { parseError: parsed.error } : {}),
        ...(parsed?.repaired === true ? { repaired: true } : {}),
      });
    }
    return out;
  }

  /** 从流式片段顶层提取 usage（Ollama 在 done 段返回 prompt_eval_count / eval_count）。
   * @param chunk 当前 NDJSON 片段。
   * @param prev 之前累积的用量，用于缺失字段的回填补齐。
   * @returns 合成后的用量；本片段无任何计数字段时原样返回 prev。
   *
   * 2026-11-08 审计 P0-3：`prev` 与本片段计数字段都可能畸形，统一经 `TokenCount.of` 收窄，
   * 保证返回给预算层的 usage 永远是有限非负数。
   */
  private usageFromChunk(
    chunk: OllamaChatStreamChunk,
    prev: ModelUsage | undefined,
  ): ModelUsage | undefined {
    if (chunk.prompt_eval_count == null && chunk.eval_count == null) {
      return prev;
    }
    // 显式 0 不得覆盖已累积的非零值（`??` 会把 0 当有效值）：只有正整数才采用本片段计数。
    // R3-U8：任一侧（本片段或已累积值）未知 ⇒ 保持 prev（未上报），不补 0 造假账。
    const prompt = TokenCount.isCount(chunk.prompt_eval_count) && chunk.prompt_eval_count > 0
      ? chunk.prompt_eval_count
      : prev?.promptTokens;
    const completion = TokenCount.isCount(chunk.eval_count) && chunk.eval_count > 0
      ? chunk.eval_count
      : prev?.completionTokens;
    if (!TokenCount.isCount(prompt) || !TokenCount.isCount(completion)) {
      return prev;
    }
    return { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion };
  }
}

import type { OllamaChatStreamChunk } from "./llamaCppModel/ollamaChatStreamChunk.ts";
import type { PipelineToolCall } from "./llamaCppModel/pipelineToolCall.ts";
import type { OllamaToolCall } from "./llamaCppModel/ollamaToolCall.ts";
