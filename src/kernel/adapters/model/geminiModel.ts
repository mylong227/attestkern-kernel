import { ModelEndpointGuard } from './modelEndpointGuard.ts';
import type {
ModelMessage,
ModelOutput,
ModelPort,
ModelRequest,
ModelToolCallRef,
ModelUsage,
StreamCallbacks,
} from '../../../contracts/ports/model/model.ts';
import { ModelCallError } from '../../../contracts/ports/model/model.ts';
import { KernelEnv } from '../../config/kernelEnv.ts';
import { endpointDefaults } from '../../util/endpointDefaults.ts';
import { ToolRoundSanitizer } from '../../util/toolRoundSanitizer.ts';
import type { GeminiModelConfig } from "./geminiModel/geminiModelConfig.ts";
import type { GeminiContent } from './geminiTypes/geminiContent.ts';
import type { GeminiResponse } from './geminiTypes/geminiResponse.ts';
import type { GeminiRole } from './geminiTypes/geminiRole.ts';
import type { GeminiStreamFrame } from './geminiTypes/geminiStreamFrame.ts';
import type { GeminiStreamState } from './geminiTypes/geminiStreamState.ts';
import type { GeminiWirePart } from './geminiTypes/geminiWirePart.ts';
import type { MessageWithAttachments } from './geminiTypes/messageWithAttachments.ts';
import { GeminiWire } from './geminiWire.ts';
import { ModelHttpErrors } from './modelHttpErrors.ts';
import { CancelledModelCallError } from './cancelledModelCallError.ts';
import { ModelRequestGuard } from './modelRequestGuard.ts';
import type { ModelResponsePayload } from './modelResponseShape.ts';
import { ModelResponseShape } from './modelResponseShape.ts';
import type { RequestStallGuard } from './requestStallGuard.ts';
import { SseFrames } from './sseFrames.ts';
import { sseParser } from './sseParser.ts';
import { StreamCompleteness } from './streamCompleteness.ts';
import { ToolCallIdAllocator } from './toolCallIdAllocator.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 适配器标识（`defaults/endpoints.json#modelAdapters` 的兜底值按它取）。 */
const ADAPTER_ID = 'gemini';

/**
 * 历史兼容的凭据别名：数据文件声明 `GEMINI_API_KEY`，旧实现还认 `GOOGLE_API_KEY`
 * （2026-12-12 CR P2-11：主变量名与模型标识改由数据文件提供，别再在代码里写第二份）。
 */
const API_KEY_ALIASES = ['GOOGLE_API_KEY'] as const;
export type { GeminiModelConfig } from "./geminiModel/geminiModelConfig.ts";

/**
 * Google Gemini 原生适配器（`generateContent` / `streamGenerateContent?alt=sse`）。
 *
 * ## 为什么单独成适配器
 *
 * `defaults/providers.json` 的 gemini 预设走 OpenAI 兼容层，与原生协议是两条通路；原生协议才支持
 * `thinkingBudget` / `functionDeclarations` / `cachedContentTokenCount`，本类补齐缺口且不影响既有预设。
 *
 * ## 协议要点（实现依据）
 *
 * - 鉴权用 `x-goog-api-key`；角色只有 `user` / `model`，system 走顶层 `systemInstruction`；
 * - 工具：`tools[0].functionDeclarations`；结果回传为 `functionResponse`（按 `name`/`id` 配对）；
 * - 流式：SSE，每帧是一个**增量** `GenerateContentResponse`；`usageMetadata` 以末帧为准。
 */
export class GeminiModel implements ModelPort {
  /** 适配器名（端口契约；本适配器固定为 `gemini`）。 */
  public readonly name = 'gemini';
  /** 解析后的 API Key（构造期已 trim 并完成 fail-closed 校验）。 */
  private readonly apiKey: string;
  /** 解析后的基址（已去尾部斜杠）。 */
  private readonly baseUrl: string;
  /** 生效模型标识（已按「配置 > GEMINI_MODEL > 兜底」解析）。 */
  private readonly model: string;
  /** 请求未显式给出时使用的输出上限。 */
  private readonly maxOutputTokens: number | undefined;
  /** 请求未显式给出时使用的推理档位。 */
  private readonly reasoningEffort: string | undefined;
  /** 请求空闲超时装配器（与 OpenAI / Anthropic / Responses / llama.cpp 共用同一份语义）。 */
  private readonly guard: ModelRequestGuard;
  /** 端点漏发 functionCall.id 时的合成 id 分配器（M51 单一真源，实例级单调）。 */
  private readonly toolIds = new ToolCallIdAllocator();

  /**
   * @param config 适配器配置（Key / 基址 / 模型 / 超时 / 输出上限 / 推理档位）。
   * @throws Error API Key 缺失时抛出（消息列出两个环境变量与 `--api-key` 出口）。
   */
  public constructor(config: GeminiModelConfig) {
    const defaults = endpointDefaults.resolveAdapter(ADAPTER_ID);
    if (defaults === undefined) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `defaults/endpoints.json 未登记 "${ADAPTER_ID}" 适配器兜底值（模型/端点/凭据 env 名的单一来源）`,
      );
    }
    const aliasKey = API_KEY_ALIASES.map((key) => (KernelEnv.current()[key] ?? '').trim()).find(
      (value) => value !== '',
    );
    const apiKey = (config.apiKey ?? '').trim() || (defaults.apiKey ?? '') || aliasKey || '';
    if (apiKey === '') {
      throw new AttestError(ErrorCode.NETWORK_ERROR, 
        `Gemini 适配器需要 API Key：请设置 ${defaults.apiKeyEnv ?? 'GEMINI_API_KEY'} 或 GOOGLE_API_KEY 环境变量，` +
          `或通过 --api-key / attestkern.json 的 apiKey 传入（fail-closed，不会发出无凭据请求）`,
      );
    }
    this.apiKey = apiKey;
    const rawBase = (config.baseUrl ?? '').trim() || defaults.baseUrl;
    this.baseUrl = rawBase.replace(/\/+$/u, '');
    const configuredModel = config.model.trim();
    this.model = configuredModel !== '' ? configuredModel : defaults.model;
    this.maxOutputTokens = GeminiWire.positiveInt(config.maxOutputTokens);
    this.reasoningEffort = config.reasoningEffort;
    this.guard = new ModelRequestGuard(config.timeoutMs ?? config.requestTimeoutMs);
  }

  /**
   * 非流式生成。
   * @param request 模型请求（消息、工具、推理档位、温度、输出上限与取消信号）。
   * @returns 统一输出（文本 / 思考 / 工具调用 / 用量 / 结束原因）；非 2xx 抛结构化错误。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      const response = await fetch(this.endpoint(false), this.buildRequest(request, guard, false));
      // 响应头到达即算「有进展」：为紧随其后的响应体读取续期。
      guard?.touch();
      if (!response.ok) {
        throw await ModelHttpErrors.from(response, `Gemini 请求失败`);
      }
      const payload = await ModelResponseShape.read(response, 'Gemini', {
        timedOutOf: () => guard?.timedOut === true,
      });
      return this.parseOutput(this.responseOf(payload));
    } catch (error) {
      throw this.guard.wrap(error, guard, `Gemini 模型请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      guard?.dispose();
    }
  }

  /** 流式生成（SSE）：末帧用量入账；失败路径携带已累积 usage。 */
  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    const guard = this.guard.open(request);
    try {
      const response = await fetch(this.endpoint(true), this.buildRequest(request, guard, true));
      guard?.touch();
      if (!response.ok) {
        throw await ModelHttpErrors.from(response, `Gemini 流式请求失败`);
      }
      const body = response.body;
      if (body === null) {
        // 明确 fail-closed：没有响应体就无法区分「空回复」与「传输被截断」。
        throw new ModelCallError(`Gemini 流式响应缺少响应体（fail-closed）`, {
          retryable: false,
        });
      }
      const state: GeminiStreamState = {
        textChunks: [],
        reasoningChunks: [],
        calls: [],
        toolIds: this.toolIds,
        usage: undefined,
        finishReason: undefined,
      };
      // 完成性标记（2026-11-07 审计 P0）：`[DONE]` 或带 finishReason 的末帧才算正常结束。
      let sawTerminal = false;
      try {
        await sseParser.read(body, (event) => {
          // 每个 SSE 事件块都算「有进展」：长响应只要持续吐字就不会被空闲超时误杀。
          guard?.touch();
          sawTerminal = this.handleStreamEvent(event.data, callbacks, state) || sawTerminal;
        });
        StreamCompleteness.assertComplete(
          { terminal: sawTerminal, finishReason: state.finishReason },
          'Gemini',
        );
      } catch (error) {
        // 失败路径同样入账：末帧前的用量已经真实产生，丢弃会让成本账本系统性偏低。
        const wrapped = this.guard.wrap(error, guard, `Gemini 模型流式请求`);
        // R4/p21-2：取消（信号已置位）同样保留已发生用量，不再丢掉整条 usage。
        throw CancelledModelCallError.attach(wrapped, request.signal, state.usage);
      }
      const text = state.textChunks.join('');
      const reasoning = state.reasoningChunks.join('');
      return {
        ...(text !== '' ? { text } : {}),
        ...(reasoning !== '' ? { reasoning, thinking: { text: reasoning } } : {}),
        ...(state.calls.length > 0 ? { toolCalls: state.calls } : {}),
        ...(state.usage !== undefined ? { usage: state.usage } : {}),
        ...(state.finishReason !== undefined ? { finishReason: state.finishReason } : {}),
      };
    } catch (error) {
      throw this.guard.wrap(error, guard, `Gemini 模型流式请求`);
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      guard?.dispose();
    }
  }

  /**
   * 构造端点 URL。
   * @param stream 是否走 SSE 流式方法。
   * @returns 完整 URL（基址未带版本段时补 `/v1beta`；模型资源名按段编码）。
   */
  private endpoint(stream: boolean): string {
    const versioned = /\/v\d+(?:beta\d*)?$/u.test(this.baseUrl)
      ? this.baseUrl
      : `${this.baseUrl}/v1beta`;
    const resource = /^(?:models|tunedModels)\//u.test(this.model)
      ? this.model
      : `models/${this.model}`;
    const path = resource
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return ModelEndpointGuard.assert(`${versioned}/${path}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`);
  }

  /**
   * 构造 fetch 请求。
   * @param request 模型请求。
   * @param guard 本次请求的空闲超时守卫（可为 undefined）。
   * @param stream 是否流式。
   * @returns POST RequestInit（JSON 请求体、`x-goog-api-key` 鉴权与可选取消信号）。
   */
  private buildRequest(
    request: ModelRequest,
    guard: RequestStallGuard | undefined,
    stream: boolean,
  ): RequestInit {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-goog-api-key': this.apiKey,
    };
    if (stream) {
      headers['accept'] = 'text/event-stream';
    }
    return {
      method: 'POST',
      headers,
      body: JSON.stringify(this.bodyOf(request)),
      // 结构事实：守卫未定义 ⟺ 调用方没有 signal（ModelRequestGuard.open 的契约），
      // 因此不需要再回退 `request.signal`（该分支不可达）。
      ...(guard !== undefined ? { signal: guard.signal } : {}),
    };
  }

  /**
   * 组装 `generateContent` / `streamGenerateContent` 请求体。
   * @param request 模型请求。
   * @returns 可直接 JSON 序列化的请求体。
   * @throws Error contents 为空或推理档位未登记时抛出（fail-closed）。
   */
  private bodyOf(request: ModelRequest): Record<string, unknown> {
    const { system, contents } = this.contentsOf(request.messages);
    if (contents.length === 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `Gemini 请求缺少可发送的 messages（contents 为空，fail-closed）`);
    }
    const body: Record<string, unknown> = { contents };
    if (system !== undefined) {
      body['systemInstruction'] = { parts: [{ text: system }] };
    }
    if (request.tools.length > 0) {
      body['tools'] = [{ functionDeclarations: GeminiWire.functionDeclarations(request.tools) }];
    }
    const generation = this.generationConfigOf(request);
    if (generation !== undefined) {
      body['generationConfig'] = generation;
    }
    return body;
  }

  /**
   * 把统一消息转换为 Gemini `contents`。
   *
   * 与 Anthropic 适配器同一口径：**只有开头连续的 system 消息**提升到 `systemInstruction`；
   * 事件历史之后的 system 消息留在原位降级为 user 内容，以保住可复用的字节级公共前缀。
   * 工具轮次先经 `ToolRoundSanitizer` 规整（丢弃孤儿 tool 结果），避免上游 400。
   * @param messages 统一消息列表。
   * @returns system 指令（无则 undefined）与已按角色合并相邻项的 contents。
   */
  private contentsOf(messages: readonly ModelMessage[]): {
    system?: string | undefined;
    contents: GeminiContent[];
  } {
    const sanitized = ToolRoundSanitizer.sanitizeToolRounds(messages);
    let head = 0;
    while (head < sanitized.length && sanitized[head]?.role === 'system') {
      head += 1;
    }
    const systemText = sanitized
      .slice(0, head)
      .map((message) => message.content)
      .join('\n')
      .trim();
    const nameById = new Map<string, string>();
    for (const message of sanitized) {
      for (const call of message.toolCalls ?? []) {
        nameById.set(call.id, call.name);
      }
    }
    const contents: GeminiContent[] = [];
    for (const message of sanitized.slice(head)) {
      const role: GeminiRole = message.role === 'assistant' ? 'model' : 'user';
      const parts = this.partsOf(message, nameById);
      if (parts.length === 0) {
        continue;
      }
      const previous = contents[contents.length - 1];
      if (previous !== undefined && previous.role === role) {
        previous.parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }
    return {
      ...(systemText === '' ? {} : { system: systemText }),
      contents,
    };
  }

  /**
   * 转换单条消息的内容分片。
   * @param message 统一消息。
   * @param nameById 工具调用 id → 工具名（供 functionResponse 与前置 functionCall 配对）。
   * @returns Gemini parts（空数组表示该消息无需发送）。
   */
  private partsOf(message: ModelMessage, nameById: ReadonlyMap<string, string>): GeminiWirePart[] {
    if (message.role === 'assistant') {
      const parts: GeminiWirePart[] = [];
      if (message.content !== '') {
        parts.push({ text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        parts.push({
          functionCall: {
            id: call.id,
            name: call.name,
            args: call.arguments,
            ...(call.thinkingSignature !== undefined && call.thinkingSignature !== ''
              ? { thoughtSignature: call.thinkingSignature }
              : call.thoughtSignature !== undefined && call.thoughtSignature !== ''
                ? { thoughtSignature: call.thoughtSignature }
                : {}),
          },
        });
      }
      return parts;
    }
    if (message.role === 'tool') {
      const id = message.toolCallId;
      // 结构不可达：sanitizeToolRounds 只重放与 assistant.toolCalls 配对的 tool 响应，
      // 因此重放到这里的 tool 消息必然带 id、且 id 必然在 nameById 中命中。
      /* v8 ignore next 3 */
      if (id === undefined) {
        return [{ text: `[工具结果] ${String(message.content)}` }];
      }
      const name = nameById.get(id) as string;
      return [
        {
          functionResponse: {
            id,
            name,
            response: { result: message.content },
          },
        },
      ];
    }
    const parts: GeminiWirePart[] = [];
    if (message.content !== '') {
      parts.push({ text: message.content });
    }
    parts.push(...this.attachmentParts(message));
    return parts;
  }

  /**
   * 把图像 / 文件附件转换为 Gemini 的 `inlineData` 分片。
   *
   * 诚实边界：Gemini 原生 API 只接受**内联 base64** 或 Files API 上传后的 `fileData`，
   * 因此 http(s) / file:// 形式的附件在此降级为文本说明（不伪装成可用输入）。
   * @param message 统一消息（可能携带 images / files）。
   * @returns inlineData 或降级说明文本分片。
   */
  private attachmentParts(message: MessageWithAttachments): GeminiWirePart[] {
    const parts: GeminiWirePart[] = [];
    for (const image of message.images ?? []) {
      const inline = GeminiWire.inlineDataOf(image.url, image.data, image.mediaType);
      parts.push(
        inline === undefined
          ? { text: `[图片不可用] 仅支持内联 base64；请重新附加或上传到 Gemini Files API。` }
          : { inlineData: inline },
      );
    }
    for (const file of message.files ?? []) {
      if (file.mediaType.startsWith('image/') || file.mediaType === 'application/pdf') {
        const inline = GeminiWire.inlineDataOf(file.url, file.data, file.mediaType);
        parts.push(
          inline === undefined
            ? {
                text: `[附件不可用] ${String(file.name)}（${String(file.mediaType)}）：仅支持内联 base64。`,
              }
            : { inlineData: inline },
        );
        continue;
      }
      // 非视觉文件无法作为 Gemini 原生输入：保留文件名 + MIME 的文本说明，上下文不丢。
      parts.push({ text: `[附件] ${String(file.name)}（${String(file.mediaType)}）` });
    }
    return parts;
  }

  /**
   * 组装 `generationConfig`（温度 / 输出上限 / 思考预算 / 结构化输出）。
   * @param request 模型请求。
   * @returns 配置对象；没有任何字段时不发该字段。
   * @throws Error 推理档位未登记时抛出（fail-closed）。
   */
  private generationConfigOf(request: ModelRequest): Record<string, unknown> | undefined {
    const config: Record<string, unknown> = {};
    const maxOutputTokens = GeminiWire.positiveInt(request.maxOutputTokens) ?? this.maxOutputTokens;
    if (maxOutputTokens !== undefined) {
      config['maxOutputTokens'] = maxOutputTokens;
    }
    if (typeof request.temperature === 'number' && Number.isFinite(request.temperature)) {
      config['temperature'] = request.temperature;
    }
    const effort = request.reasoningEffort ?? this.reasoningEffort;
    const thinking = GeminiWire.thinkingConfigOf(
      effort,
      GeminiWire.thinkingBudgetCapFor(this.model),
    );
    if (thinking !== undefined) {
      config['thinkingConfig'] = thinking;
    }
    const format = GeminiWire.responseFormatOf(request.responseFormat);
    if (format !== undefined) {
      Object.assign(config, format);
    }
    return Object.keys(config).length > 0 ? config : undefined;
  }

  /**
   * 校验非流式 2xx 响应体并收窄为 {@link GeminiResponse}（2026-11-08 审计 §5.4）。
   *
   * Gemini 与其余四家的语义差异：HTTP 200 **可以合法地没有 candidate**——当
   * `promptFeedback.blockReason`（安全/策略拦截）非空时，官方返回只有反馈、没有候选。
   * 因此顺序必须是「先判拦截、再要求候选」：
   *  - 有 blockReason ⇒ 抛 `status=200 / retryable=false` 的结构化错误（不伪造空成功）；
   *  - 无 blockReason 且 candidates 缺失/为空/null ⇒ 形状非法（`ModelResponseShape.malformed`）；
   *  - 有至少一个候选 ⇒ 交给既有 {@link parseOutput}（解析路径不变）。
   * @param payload 经共享形状守卫读取的响应体（已排除 JSON 畸形与错误信封）。
   * @returns 可交给 {@link parseOutput} 的 Gemini 响应。
   * @throws ModelCallError 安全拦截（带 blockReason）或 candidates 缺失/为空时抛出。
   */
  private responseOf(payload: ModelResponsePayload): GeminiResponse {
    const blockReason = GeminiModel.blockReasonOf(payload.body);
    if (blockReason !== undefined) {
      throw new ModelCallError(`Gemini 响应被安全策略拦截: ${String(blockReason)}`, {
        status: 200,
        retryable: false,
        responseBody: payload.text.slice(0, ModelResponseShape.MAX_BODY_CHARS),
      });
    }
    if (!GeminiModel.hasCandidates(payload.body)) {
      throw ModelResponseShape.malformed(
        'Gemini',
        `缺少候选回答 candidates（缺失 / 为空数组 / null，且无 promptFeedback.blockReason）`,
        payload.text,
      );
    }
    return payload.body as GeminiResponse;
  }

  /**
   * 读取 `promptFeedback.blockReason`（可选字段，非必填守卫能覆盖的形态）。
   * @param body 已解析的响应体（unknown）。
   * @returns 非空拦截原因；无拦截或字段形状不合法时 undefined。
   */
  private static blockReasonOf(body: unknown): string | undefined {
    const record = GeminiModel.recordOf(body);
    const feedback = record?.['promptFeedback'];
    const feedbackRecord = GeminiModel.recordOf(feedback);
    const reason = feedbackRecord?.['blockReason'];
    return typeof reason === 'string' && reason.trim() !== '' ? reason : undefined;
  }

  /**
   * 判断响应体是否含至少一个候选（array 且 length > 0）。
   * @param body 已解析的响应体（unknown）。
   * @returns 至少一个候选时为 true。
   */
  private static hasCandidates(body: unknown): boolean {
    const candidates = GeminiModel.recordOf(body)?.['candidates'];
    return Array.isArray(candidates) && candidates.length > 0;
  }

  /**
   * 把未知值窄化为普通对象（排除 null / 数组 / 标量）。
   *
   * 说明：这里只服务 Gemini 的**可选**嵌套字段（`promptFeedback` / `candidates`）；
   * 必填字段的守卫仍由共享的 `ModelResponseShape` 负责，不重复实现其语义。
   * @param value 待窄化的值。
   * @returns 普通对象；不满足时 undefined。
   */
  private static recordOf(value: unknown): Record<string, unknown> | undefined {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return value as Record<string, unknown>;
  }

  /**
   * 解析非流式响应（入参已由 {@link responseOf} 通过候选/拦截校验）。
   * @param body Gemini `GenerateContentResponse`（至少有一个候选）。
   * @returns 统一输出（文本 / 思考 / 工具调用 / 用量 / 结束原因）。
   */
  private parseOutput(body: GeminiResponse): ModelOutput {
    const candidate = body.candidates?.[0];
    const textChunks: string[] = [];
    const reasoningChunks: string[] = [];
    const calls: ModelToolCallRef[] = [];
    for (const part of candidate?.content?.parts ?? []) {
      if (typeof part.text === 'string' && part.text !== '') {
        if (part.thought === true) {
          reasoningChunks.push(part.text);
        } else {
          textChunks.push(part.text);
        }
      }
      if (part.functionCall !== undefined) {
        const call = GeminiWire.toolCallOf(part.functionCall, this.toolIds);
        if (call !== undefined) {
          calls.push(call);
        }
      }
    }
    const output: {
      text?: string;
      reasoning?: string;
      thinking?: { text?: string };
      toolCalls?: readonly ModelToolCallRef[];
      usage?: ModelUsage;
      finishReason?: string;
    } = {};
    const text = textChunks.join('');
    const reasoning = reasoningChunks.join('');
    if (text !== '') {
      output.text = text;
    }
    if (reasoning !== '') {
      output.reasoning = reasoning;
      output.thinking = { text: reasoning };
    }
    if (calls.length > 0) {
      output.toolCalls = calls;
    }
    const usage = GeminiWire.usageOf(body.usageMetadata);
    if (usage !== undefined) {
      output.usage = usage;
    }
    // 结束原因只可能来自 wire 的 finishReason：responseOf 已把 `promptFeedback.blockReason`
    // 转成抛错，因此这里不再重复判拦截。
    const finishReason = GeminiWire.finishReasonOf(candidate?.finishReason);
    if (finishReason !== undefined) {
      output.finishReason = finishReason;
    }
    return output;
  }

  /**
   * 处理单个 SSE 帧（text / functionCall / usageMetadata / finishReason / error）。
   * @param data SSE `data:` 负载（JSON 文本；`[DONE]` 忽略）。
   * @param callbacks 流式回调。
   * @param state 跨帧累积状态（就地更新）。
   * @returns 本帧是否为协议级终止（`[DONE]` 或携带 finishReason）。
   * @throws ModelCallError 帧非法或携带流中错误时抛出（fail-closed）。
   */
  private handleStreamEvent(
    data: string,
    callbacks: StreamCallbacks,
    state: GeminiStreamState,
  ): boolean {
    if (data === '[DONE]') {
      return true;
    }
    // 2026-11-12 审计 P2（M51）：第二份裸 JSON.parse 收口到 SseFrames.parse——
    // 该工具存在的理由正是「三条通路各写一份裸 parse 必然漂移」，Gemini 的副本
    // 漏掉了 provider 名与原始帧文本的诊断上下文。
    const frame = SseFrames.parse(data, 'Gemini') as GeminiStreamFrame;
    if (frame.error !== undefined) {
      throw GeminiWire.streamErrorOf(frame.error);
    }
    const candidate = frame.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (typeof part.text === 'string' && part.text !== '') {
        if (part.thought === true) {
          state.reasoningChunks.push(part.text);
        } else {
          callbacks.onText(part.text);
          state.textChunks.push(part.text);
        }
      }
      if (part.functionCall !== undefined) {
        const call = GeminiWire.toolCallOf(part.functionCall, state.toolIds);
        if (call !== undefined) {
          // 合并键必须是**协议层可复现**的 id：Gemini 不保证服务端 id，无 id 的调用每帧都会
          // 拿到新合成的 id ⇒ 旧判据 `item.id === call.id` 恒不命中，合并分支是死代码
          // （2026-12-12 CR P2-7）。只有端点显式给了 id 才按 id 合并分片参数。
          const explicitId = (part.functionCall.id ?? '').trim() !== '';
          const existing = explicitId
            ? state.calls.find((item) => item.id === call.id && item.name === call.name)
            : undefined;
          let merged = call.arguments;
          if (existing === undefined) {
            state.calls.push(call);
          } else {
            existing.arguments = { ...existing.arguments, ...call.arguments };
            merged = existing.arguments;
          }
          callbacks.onToolInput?.({
            id: call.id,
            name: call.name,
            partialJson: JSON.stringify(merged),
          });
        }
      }
    }
    const usage = GeminiWire.usageOf(frame.usageMetadata);
    if (usage !== undefined) {
      state.usage = usage;
    }
    // 与非流式 `responseOf` 同口径：`promptFeedback.blockReason` 是整条提示被安全策略
    // 拦截，不是「正常的空回答」。旧实现把它折成 finishReason=content_filter 并正常返回，
    // 上层只会看到一次空步；同一请求切非流式却抛结构化错误——安全事件被静默成空转。
    const blockReason = GeminiModel.blockReasonOf(frame);
    if (blockReason !== undefined) {
      throw new ModelCallError(`Gemini 流式响应被安全策略拦截: ${String(blockReason)}`, {
        status: 200,
        retryable: false,
      });
    }
    const finishReason = GeminiWire.finishReasonOf(candidate?.finishReason);
    if (finishReason !== undefined) {
      state.finishReason = finishReason;
    }
    return finishReason !== undefined;
  }
}
