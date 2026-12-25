import type { ModelMessage, ModelRequest, ModelToolSpec } from '../../../contracts/ports/model/model.ts';
import { ToolRoundSanitizer } from '../../util/api/toolRounds.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import type { OpenAiCompatibleConfig } from './openAiCompatibleModel/openAiCompatibleConfig.ts';
import type { RequestStallGuard } from './requestStallGuard.ts';

/** OpenAI 兼容 chat/completions 请求体与 wire 消息映射（纯协议 codec，不含 I/O）。 */
export class OpenAiWireMapper {
  public constructor(private readonly config: OpenAiCompatibleConfig) {}

  /** 构造请求体。
   * @param request 模型请求，决定 body 内容。
   * @param guard 本次请求的空闲超时守卫（可选）；给出时以其组合信号作为 fetch signal，
   *              缺省则不带 signal（与改造前该分支逐字一致）。
   * @param bodyOverrides 流式分支的附加字段（`stream` / `stream_options`）；给出时**只序列化一次**。
   * @returns 可直接交给 fetch 的 RequestInit（POST、鉴权头与 JSON 序列化后的请求体）。
   */
  public buildRequest(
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
}
