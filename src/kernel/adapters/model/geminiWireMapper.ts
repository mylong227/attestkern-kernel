import type { ModelMessage, ModelRequest } from '../../../contracts/ports/model/model.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { ToolRoundSanitizer } from '../../util/api/toolRounds.ts';
import type { GeminiContent } from './geminiTypes/geminiContent.ts';
import type { GeminiRole } from './geminiTypes/geminiRole.ts';
import type { GeminiWirePart } from './geminiTypes/geminiWirePart.ts';
import type { MessageWithAttachments } from './geminiTypes/messageWithAttachments.ts';
import type { GeminiWireMapperOptions } from './geminiModel/geminiWireMapperOptions.ts';
import { GeminiWire } from './geminiWire.ts';
import type { RequestStallGuard } from './requestStallGuard.ts';

/** Gemini generateContent 请求体与 contents/parts 映射（纯协议 codec，不含 I/O）。 */
export class GeminiWireMapper {
  public constructor(private readonly options: GeminiWireMapperOptions) {}

  /**
   * 构造 fetch 请求。
   * @param request 模型请求。
   * @param guard 本次请求的空闲超时守卫（可为 undefined）。
   * @param stream 是否流式。
   * @returns POST RequestInit（JSON 请求体、`x-goog-api-key` 鉴权与可选取消信号）。
   */
  public buildRequest(
    request: ModelRequest,
    guard: RequestStallGuard | undefined,
    stream: boolean,
  ): RequestInit {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-goog-api-key': this.options.apiKey,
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
    const maxOutputTokens = GeminiWire.positiveInt(request.maxOutputTokens) ?? this.options.maxOutputTokens;
    if (maxOutputTokens !== undefined) {
      config['maxOutputTokens'] = maxOutputTokens;
    }
    if (typeof request.temperature === 'number' && Number.isFinite(request.temperature)) {
      config['temperature'] = request.temperature;
    }
    const effort = request.reasoningEffort ?? this.options.reasoningEffort;
    const thinking = GeminiWire.thinkingConfigOf(
      effort,
      GeminiWire.thinkingBudgetCapFor(this.options.model),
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

}
