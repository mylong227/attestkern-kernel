import type { ModelMessage, ModelRequest, ModelResponseFormat, ModelToolSpec } from '../../../contracts/ports/model/model.ts';
import {
AnthropicCacheBreakpoints,
type AnthropicWireBlock,
type AnthropicWireMessage,
} from './anthropicCacheBreakpoints.ts';
import type { AnthropicModelConfig } from './anthropicModel/anthropicModelConfig.ts';
import { AnthropicThinking } from './anthropicThinking.ts';
import { ModelReasoningEfforts } from './modelReasoningEfforts.ts';
import { ModelResponseFormats } from './modelResponseFormats.ts';
import type { RequestStallGuard } from './requestStallGuard.ts';

/** Anthropic Messages API 请求体与 wire block 映射（纯协议 codec，不含 I/O）。 */
export class AnthropicWireMapper {
  private readonly cacheBreakpoints = new AnthropicCacheBreakpoints();

  public constructor(private readonly config: AnthropicModelConfig) {}

  /**
   * 构造请求。
   * @param request 模型请求（system 被剥离为独立字段并打 ephemeral 缓存断点）。
   * @param guard 本次请求的空闲超时守卫（可选）；给出时以其组合信号作为 fetch signal。
   * @returns 可直接交给 fetch 的 RequestInit（POST、协议头、JSON 请求体与可选取消信号）。
   */
  public buildRequest(request: ModelRequest, guard?: RequestStallGuard): RequestInit {
    const { system, messages } = this.splitSystem(request.messages);
    return {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(
        this.wireBody(
          system,
          messages,
          request.tools,
          request.responseFormat,
          request.reasoningEffort,
          request.maxOutputTokens,
        ),
      ),
      // V2：协作式取消——signal 存在时透传给 fetch，取消即中断在飞请求。
      // S2：改为守卫的组合信号（空闲超时 ∪ 调用方取消），二者任一触发都中断在飞请求。
      // 结构事实：守卫未定义 ⟺ 调用方没有 signal（ModelRequestGuard.open 的契约），
      // 因此这里不需要再回退 `request.signal`（该分支不可达）。
      ...(guard !== undefined ? { signal: guard.signal } : {}),
    };
  }

  /**
   * 组装请求体：system 独立成 text block，消息侧按**滚动窗口**打缓存断点。
   *
   * 前缀稳定性：断点只**追加/前移**，不重排消息顺序、不插入动态内容，
   * 因此第 N 轮发出的前缀在第 N+1 轮仍是逐字节前缀（`prefix-stability.mjs` 度量的不变量）。
   *
   * @param system 剥离出的 system 文本（undefined 表示无 system 段）。
   * @param messages 已剥离 system 的 wire 消息（tool 角色已映射为 user）。
   * @param tools 统一工具规格列表（转 Anthropic tools 结构）。
   * @returns 可直接 JSON.stringify 的请求体对象。
   */
  private wireBody(
    system: string | undefined,
    messages: readonly AnthropicWireMessage[],
    tools: readonly ModelToolSpec[],
    format?: ModelResponseFormat,
    effort?: string,
    maxOutputTokens?: number,
  ): Record<string, unknown> {
    const plan = this.cacheBreakpoints.plan(messages, system !== undefined);
    // 结构化输出（2026-10-11）：Anthropic **没有** response_format 一类字段，等价实现是
    // 「注入一个 input_schema=schema 的工具 + tool_choice 强制它」。见 ModelResponseFormats。
    const forced = ModelResponseFormats.toAnthropicForcedTool(format);
    const wireTools = this.toTools(tools);
    // 推理强度（2026-10-11）：Anthropic 用 `thinking:{type:'enabled',budget_tokens}`，
    // 且**硬约束 max_tokens > budget_tokens** —— 故这里同时抬高 max_tokens（见 ModelReasoningEfforts）。
    const thinking = ModelReasoningEfforts.toAnthropic(effort);
    // Anthropic 硬约束 max_tokens > thinking.budget_tokens：只有启用 thinking 时才需要地板；
    // 未启用时调用方显式上限必须原样生效（旧实现无条件 Math.max 到 4096，静默突破成本上界）。
    const defaultMaxTokens = ModelReasoningEfforts.anthropicMaxTokens(
      effort,
      this.config.maxTokens,
    );
    const explicit = typeof maxOutputTokens === 'number' && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0
      ? Math.floor(maxOutputTokens)
      : undefined;
    const cappedMaxTokens =
      thinking === undefined
        ? (explicit ?? defaultMaxTokens)
        : (explicit === undefined ? defaultMaxTokens : Math.max(explicit, defaultMaxTokens));
    return {
      model: this.config.model,
      max_tokens: cappedMaxTokens,
      ...(thinking === undefined ? {} : thinking),
      // V2.1（C10 prompt caching）：system 作为独立 text block 并打上 ephemeral
      // 缓存断点——system 前缀跨回合稳定（不变内容 + 追加），命中缓存可省重复
      // 计费 token。Anthropic 专属字段；system 缺省时保持原行为（不带该字段）。
      ...(system !== undefined
        ? {
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          }
        : {}),
      messages: plan.messages,
      tools: forced === undefined ? wireTools : [...wireTools, forced.tool],
      ...(forced === undefined ? {} : { tool_choice: forced.toolChoice }),
    };
  }

  /** 请求头。
   * @returns 含 content-type、x-api-key 鉴权与 anthropic-version 协议版本的头集合。
   */
  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      'x-api-key': this.config.apiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  /**
   * 拆分 system 消息（Anthropic 用独立字段，且 `messages` 里**没有** system 角色）。
   *
   * **只有开头连续的 system 消息**才提升进顶层 `system` 字段；出现在事件历史**之后**的
   * system 消息（典型：每步随查询变化的 repo-map 尾段、运行期提示）**留在原位**并降级为
   * `user` 消息。理由是一条物理事实：Anthropic 的提示缓存只复用**字节级公共前缀**，而顶层
   * `system` 排在**所有消息之前**——一旦把逐步变化的尾段提升上去，其后整段事件历史（提示里
   * 的大头）每一步都会重新计费。`StepContextBuilder` 已按「固定头 → 事件历史 → 动态尾段」
   * 排布（P_prefix 治理），若这里把尾段搬回最前，等于在 wire 层把该治理**静默撤销**。
   *
   * 现场度量（同一 fixture，`tests/unit/anthropicWirePrefix.test.ts`）：提升时整请求前缀复用率
   * **~17%**；留在原位后 **≥ 90%**。零信息损失（内容逐字节不变，只换承载角色与位置）。
   *
   * @param messages 统一消息列表。
   * @returns system 文本（开头无 system 消息时为 undefined）与剥离后的 wire 消息数组
   *          （tool 角色映射为 user 以兼容 Anthropic 协议；非开头的 system 同样降级为 user）。
   */
  private splitSystem(messages: readonly ModelMessage[]): {
    system?: string | undefined;
    messages: AnthropicWireMessage[];
  } {
    let head = 0;
    while (head < messages.length && messages[head]?.role === 'system') {
      head += 1;
    }
    const system = messages
      .slice(0, head)
      .map((message) => message.content)
      .join('\n');
    const rest = messages.slice(head).map((message) => ({
      // assistant 保持原角色；user / tool / 非开头 system 一律映射为 user。
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: this.toWireContent(message),
    }));
    return { system: system === '' ? undefined : system, messages: rest };
  }

  /**
   * 构造单条消息的 content：无附件时保持原字符串（向后兼容）；
   * 带图像/工具块时构造为 block 数组。
   *
   * **工具配对（2026-11-07 审计 P0）**：Anthropic Messages API 硬性要求
   * `assistant.tool_use` 与紧随其后的 `user.tool_result` 按 id 一一配对。
   * 旧实现只把 tool 角色降级成纯文本 user 消息，也没有把 assistant.toolCalls 发成
   * tool_use 块——工具轮必然 400。此处两条通路一起补齐。
   *
   * @param message 统一消息（可能携带图像、文件附件与工具调用/结果）。
   * @returns 纯文本时返回字符串；含视觉输入或工具块时返回分段数组。
   */
  private toWireContent(message: ModelMessage): string | AnthropicWireBlock[] {
    if (message.role === 'tool') {
      return this.toolResultBlocks(message);
    }
    const thinkingBlocks =
      message.role === 'assistant' ? AnthropicThinking.wireBlocks(message) : undefined;
    const toolUseBlocks = message.role === 'assistant' ? this.toolUseBlocks(message) : [];
    const images = message.images;
    const imageFiles = (message.files ?? []).filter((f) => f.mediaType.startsWith('image/'));
    const textFiles = (message.files ?? []).filter((f) => !f.mediaType.startsWith('image/'));
    if (
      thinkingBlocks === undefined &&
      toolUseBlocks.length === 0 &&
      (images === undefined || images.length === 0) &&
      imageFiles.length === 0 &&
      textFiles.length === 0
    ) {
      // Anthropic 拒绝空 text block：助手空正文回填一个空格，避免整轮 400。
      if (message.content === '' && message.role === 'assistant') {
        return [{ type: 'text', text: ' ' }];
      }
      return message.content;
    }
    const blocks: AnthropicWireBlock[] = [];
    if (thinkingBlocks !== undefined) {
      // thinking 块与正文块已由 AnthropicThinking 组装（签名必须原样回传）。
      blocks.push(...thinkingBlocks);
    } else if (message.content !== '') {
      // Anthropic 拒绝空 text block：只有真正有正文时才发。
      blocks.push({ type: 'text', text: message.content });
    }
    blocks.push(...toolUseBlocks);
    for (const image of images ?? []) {
      if (image.url !== undefined) {
        blocks.push({ type: 'image', source: { type: 'url', url: image.url } });
      } else if (image.data !== undefined) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: image.mediaType ?? 'application/octet-stream',
            data: image.data,
          },
        });
      } else {
        blocks.push({ type: 'text', text: `[图片不可用] 文件内容已不可读，请让用户重新附加。` });
      }
    }
    for (const file of imageFiles) {
      if (file.url !== undefined) {
        blocks.push({ type: 'image', source: { type: 'url', url: file.url } });
      } else if (file.data !== undefined) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: file.mediaType, data: file.data },
        });
      } else {
        blocks.push({
          type: 'text',
          text: `[附件不可用] ${String(file.name)}（${String(file.mediaType)}）：文件内容已不可读，请让用户重新附加。`,
        });
      }
    }
    for (const file of textFiles) {
      // Anthropic 原生支持 PDF document block（base64）；其它非图片文件仍以文本说明注入。
      if (file.mediaType === 'application/pdf' && file.data !== undefined) {
        blocks.push({
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: file.data },
        });
      } else if (file.data === undefined && file.url === undefined) {
        blocks.push({
          type: 'text',
          text: `[附件不可用] ${String(file.name)}（${String(file.mediaType)}）：文件内容已不可读，请让用户重新附加。`,
        });
      } else {
        blocks.push({ type: 'text', text: `[附件] ${String(file.name)} (${String(file.mediaType)})` });
      }
    }
    return blocks;
  }

  /**
   * assistant 消息里的工具调用 → Anthropic `tool_use` 块（id/name/input 原样）。
   *
   * @param message 统一消息（只读其 `toolCalls`）。
   * @returns tool_use 块数组；无工具调用时为空数组。
   */
  private toolUseBlocks(message: ModelMessage): AnthropicWireBlock[] {
    // 调用方（messagesOf）只在 role==='assistant' 时进入本方法。
    const calls = message.toolCalls;
    if (calls === undefined || calls.length === 0) {
      return [];
    }
    return calls.map((call) => ({
      type: 'tool_use',
      id: call.id,
      name: call.name,
      input: call.arguments,
    }));
  }

  /**
   * tool 消息 → Anthropic `tool_result` 块（按 `toolCallId` 与前置 tool_use 配对）。
   *
   * 契约上 tool 消息必带 id；缺失时降级为文本说明（绝不伪造 id 触发上游 400，
   * 也绝不把结果静默丢弃）。
   *
   * @param message 统一消息（tool 角色）。
   * @returns 只含一个 tool_result（或降级文本）块的数组。
   */
  private toolResultBlocks(message: ModelMessage): AnthropicWireBlock[] {
    const id = message.toolCallId;
    const text = message.content === '' ? `(无输出)` : message.content;
    if (id === undefined || id === '') {
      return [{ type: 'text', text: `[工具结果缺少 tool_call_id] ${String(text)}` }];
    }
    return [{ type: 'tool_result', tool_use_id: id, content: text }];
  }

  /**
   * 把 tool_use.input 收窄为参数对象：非对象（null/数组/标量）→ 空参数 + parseError。
   *
   * @param input wire 层原始 input（不可信）。
   * @returns 参数对象（或空对象）与可选 parseError。
   */
  public static toolInputOf(input: unknown): {
    readonly arguments: Record<string, unknown>;
    readonly parseError?: string;
  } {
    if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
      return { arguments: input as Record<string, unknown> };
    }
    return {
      arguments: {},
      parseError: `Anthropic tool_use.input 不是对象（收到 ${String(input === null ? 'null' : typeof input)}），已拒绝执行`,
    };
  }

  /** 工具转 Anthropic 格式。
   * @param tools 统一工具规格列表。
   * @returns Anthropic tools 数组（name/description/input_schema 平铺结构）。
   */
  private toTools(tools: readonly ModelToolSpec[]): unknown[] {
    return tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
  }

}
