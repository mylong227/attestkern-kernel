import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { SecretRedactor } from '../../foundation/secretRedactor.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { AgUiActivityMapper } from './aguiActivityMapper.ts';
import type { AgUiEventMapperOptions } from "./aguiEventMapper/agUiEventMapperOptions.ts";
import { AgUiJsonPatch } from './aguiJsonPatch.ts';
import type { AgUiEvent } from './aguiProtocol/agUiEvent.ts';
import type { AgUiMessagesSnapshotEvent } from './aguiProtocol/agUiMessagesSnapshotEvent.ts';
import type { AgUiReasoningContentEvent } from './aguiProtocol/agUiReasoningContentEvent.ts';
import type { AgUiReasoningEndEvent } from './aguiProtocol/agUiReasoningEndEvent.ts';
import type { AgUiReasoningStartEvent } from './aguiProtocol/agUiReasoningStartEvent.ts';
import type { AgUiRunErrorEvent } from './aguiProtocol/agUiRunErrorEvent.ts';
import type { AgUiRunFinishedEvent } from './aguiProtocol/agUiRunFinishedEvent.ts';
import type { AgUiRunStartedEvent } from './aguiProtocol/agUiRunStartedEvent.ts';
import type { AgUiStepFinishedEvent } from './aguiProtocol/agUiStepFinishedEvent.ts';
import type { AgUiStepStartedEvent } from './aguiProtocol/agUiStepStartedEvent.ts';
import type { AgUiTextMessageContentEvent } from './aguiProtocol/agUiTextMessageContentEvent.ts';
import type { AgUiTextMessageEndEvent } from './aguiProtocol/agUiTextMessageEndEvent.ts';
import type { AgUiTextMessageStartEvent } from './aguiProtocol/agUiTextMessageStartEvent.ts';
import type { AgUiToolCallArgsEvent } from './aguiProtocol/agUiToolCallArgsEvent.ts';
import type { AgUiToolCallEndEvent } from './aguiProtocol/agUiToolCallEndEvent.ts';
import type { AgUiToolCallResultEvent } from './aguiProtocol/agUiToolCallResultEvent.ts';
import type { AgUiToolCallStartEvent } from './aguiProtocol/agUiToolCallStartEvent.ts';
import { AgUiStateMapper } from './aguiStateMapper.ts';
export type { AgUiEventMapperOptions } from "./aguiEventMapper/agUiEventMapperOptions.ts";

/**
 * AttestKernel 会话事件 → AG-UI 事件的映射器（单 run 实例）。
 *
 * 只做「事件翻译」：正文 → `TEXT_MESSAGE_*`，工具 → `TOOL_CALL_*`，计划/待办 → `STATE_SNAPSHOT`
 * （首个）或 `STATE_DELTA`（后续 JSON Patch），其余（提问 / 回合 diff / 用量）→ `CUSTOM`。
 * 工具/子代理活动走独立的 {@link activities}（由事件流组合），不改变既有 `map` 的事件序列。
 * 不解析前端状态，也不改现有 SSE/RPC。
 */
export class AgUiEventMapper {
  /**
   * 协议控制字段（打码白名单）：这些键的值是恢复协议的一部分，不是凭据。
   *
   * 2026-12-12 CR5：`resumeToken` 由宿主前端原样带回才能构造 `ResumeCommand`；按键名
   * 当成凭据打码会让 AG-UI 面的挂起/恢复永久不可用（令牌不符 ⇒ RESUME_INVALID）。
   */
  private static readonly CONTROL_KEYS: ReadonlySet<string> = new Set(['resumeToken']);
  /** 会话线程 id。 */
  private readonly threadId: string;
  /** 本次 run id。 */
  private readonly runId: string;
  /** 会话状态映射器（快照 / JSON Patch 增量）。 */
  private readonly stateMapper: AgUiStateMapper;
  /** 工具 / 子代理活动映射器。 */
  private readonly activityMapper: AgUiActivityMapper;
  /** 最近一条助手正文（RUN_FINISHED 的 result.finalText）。 */
  private lastText = '';
  /** 已映射的步数（助手消息 + 工具调用）。 */
  private steps = 0;

  /**
   * @param options 线程 / run 标识。
   */
  public constructor(options: AgUiEventMapperOptions) {
    this.threadId = options.threadId;
    this.runId = options.runId;
    this.stateMapper = new AgUiStateMapper(new AgUiJsonPatch());
    this.activityMapper = new AgUiActivityMapper();
  }

  /**
   * RUN_STARTED 事件。
   * @param input 本次输入（可选）。
   * @returns RUN_STARTED。
   */
  public runStarted(input?: unknown): AgUiRunStartedEvent {
    return {
      type: 'RUN_STARTED',
      threadId: this.threadId,
      runId: this.runId,
      timestamp: Date.now(),
      ...(input !== undefined ? { input } : {}),
    };
  }

  /**
   * RUN_FINISHED 事件（带最终文本与步数）。
   * @returns RUN_FINISHED。
   */
  public runFinished(): AgUiRunFinishedEvent {
    return {
      type: 'RUN_FINISHED',
      threadId: this.threadId,
      runId: this.runId,
      timestamp: Date.now(),
      result: { finalText: this.lastText, steps: this.steps },
    };
  }

  /**
   * RUN_ERROR 事件。
   * @param message 可读错误。
   * @param code 错误码（取消为 `CANCELLED`）。
   * @returns RUN_ERROR。
   */
  public runError(message: string, code?: string): AgUiRunErrorEvent {
    return {
      type: 'RUN_ERROR',
      message,
      timestamp: Date.now(),
      ...(code !== undefined ? { code } : {}),
    };
  }

  /**
   * STEP 事件（2026-10-29：此前声明但不产生）。
   *
   * 本适配层把「一次 run」作为一个粗粒度 step（`stepName:'run'`），保证 STARTED/FINISHED
   * 成对出现；更细的步边界需要会话事件带 step 标识，属后续演进。
   * @param phase `started` 或 `finished`。
   * @param stepName 步骤名（成对相同）。
   * @returns 对应的 STEP_STARTED / STEP_FINISHED。
   */
  public step(
    phase: 'started' | 'finished',
    stepName = 'run',
  ): AgUiStepStartedEvent | AgUiStepFinishedEvent {
    return phase === 'started'
      ? { type: 'STEP_STARTED', stepName, timestamp: Date.now() }
      : { type: 'STEP_FINISHED', stepName, timestamp: Date.now() };
  }

  /**
   * 初始状态事件（AG-UI 恢复语义）：把前端传入的 state 作为首个 STATE_SNAPSHOT 下发。
   * @param state 前端传入的初始状态。
   * @returns STATE_SNAPSHOT；空对象时为空数组。
   */
  public initialState(state: Readonly<Record<string, unknown>>): readonly AgUiEvent[] {
    return this.stateMapper.replace(state);
  }

  /**
   * 把一条会话事件映射为 0..N 条 AG-UI 事件。
   * @param event 会话事件。
   * @returns AG-UI 事件序列。
   */
  public map(event: SessionEvent): readonly AgUiEvent[] {
    const payload = AgUiEventMapper.payloadOf(event);
    switch (event.type) {
      case 'assistant':
        return this.assistantEvents(event, payload);
      case 'reasoning':
        return this.reasoningEvents(event, payload);
      case 'tool_call':
        return this.toolCallEvents(payload);
      case 'tool_result':
        return this.toolResultEvents(payload);
      case 'todo':
        return this.stateMapper.update('todos', payload['todos']);
      case 'plan':
        return this.stateMapper.update('plan', payload);
      case 'question':
      case 'turn_verification':
      case 'turn_diff':
        return [this.custom(event.type, payload)];
      case 'turn_interrupted':
        // R1：挂起映射为 AG-UI CUSTOM（宿主前端可渲染「等待裁决」并收集 resume 命令）+ 状态面。
        // D8：`stateMapper.update('interrupted', …)` 让前端状态树持有挂起事实——渲染层不必
        // 依赖 CUSTOM 事件时序；turn_resumed 到达时以空对象清除（见下方分支）。
        return [
          ...this.stateMapper.update('interrupted', payload),
          this.custom('turn_interrupted', payload),
        ];
      case 'turn_resumed':
        // R1：恢复映射为 CUSTOM + 状态清除（D8 对称面：挂起状态消费完成）。
        return [
          ...this.stateMapper.update('interrupted', undefined),
          this.custom('turn_resumed', payload),
        ];
      case 'model':
        return [this.custom('usage', payload['usage'])];
      case 'system': {
        // 2026-11-07 审计 P1-52：只把用户可见的 `【…】` 通知转成 CUSTOM 事件；
        // 内部提示（规划/repo-map）不进入 AG-UI 客户端视图。
        const text = AgUiEventMapper.textOf(payload, 'content');
        return text.startsWith(`【`) ? [this.custom('system', payload)] : [];
      }
      default:
        return [];
    }
  }

  /**
   * assistant 事件：思考链 → REASONING_*，正文 → TEXT_MESSAGE_*。
   * @param event 源事件。
   * @param payload 事件负载。
   * @returns AG-UI 事件序列。
   */
  private assistantEvents(
    event: SessionEvent,
    payload: Record<string, unknown>,
  ): readonly AgUiEvent[] {
    const out: AgUiEvent[] = [];
    this.steps += 1;
    const reasoning = AgUiEventMapper.textOf(payload, 'reasoning');
    if (reasoning !== '') out.push(...this.reasoningUpdate(`${event.id}-thought`, reasoning));
    const content = AgUiEventMapper.textOf(payload, 'content');
    if (content !== '') {
      this.lastText = content;
      out.push(...AgUiEventMapper.textUpdate(event.id, content));
    }
    return out;
  }

  /**
   * reasoning 事件 → REASONING_*。
   * @param event 源事件。
   * @param payload 事件负载。
   * @returns AG-UI 事件序列。
   */
  private reasoningEvents(
    event: SessionEvent,
    payload: Record<string, unknown>,
  ): readonly AgUiEvent[] {
    const content = AgUiEventMapper.textOf(payload, 'content');
    return content === '' ? [] : this.reasoningUpdate(event.id, content);
  }

  /**
   * tool_call 事件 → TOOL_CALL_START / ARGS / END。
   * @param payload 事件负载（callId / name / args）。
   * @returns AG-UI 事件序列。
   */
  private toolCallEvents(payload: Record<string, unknown>): readonly AgUiEvent[] {
    const toolCallId = AgUiEventMapper.textOf(payload, 'callId');
    if (toolCallId === '') return [];
    this.steps += 1;
    const name = AgUiEventMapper.textOf(payload, 'name');
    const args = AgUiEventMapper.jsonOf(payload['args']);
    return [
      { type: 'TOOL_CALL_START', toolCallId, toolCallName: name, timestamp: Date.now() },
      { type: 'TOOL_CALL_ARGS', toolCallId, delta: args, timestamp: Date.now() },
      { type: 'TOOL_CALL_END', toolCallId, timestamp: Date.now() },
    ];
  }

  /**
   * tool_result 事件 → TOOL_CALL_RESULT。
   * @param payload 事件负载（callId / ok / output / error）。
   * @returns AG-UI 事件序列。
   */
  private toolResultEvents(payload: Record<string, unknown>): readonly AgUiEvent[] {
    const toolCallId = AgUiEventMapper.textOf(payload, 'callId');
    if (toolCallId === '') return [];
    const ok = payload['ok'] === true;
    const text = ok
      ? AgUiEventMapper.textOf(payload, 'output')
      : AgUiEventMapper.textOf(payload, 'error');
    return [
      {
        type: 'TOOL_CALL_RESULT',
        messageId: `tool-${toolCallId}`,
        toolCallId,
        content: text === '' ? (ok ? `(无输出)` : `工具执行失败`) : text,
        role: 'tool',
        timestamp: Date.now(),
      },
    ];
  }

  /**
   * 工具 / 子代理进展 → ACTIVITY_*（与 `map` 分开，保持既有事件序列不变）。
   * @param event 会话事件。
   * @returns 活动事件序列；无活动语义时为空数组。
   */
  public activities(event: SessionEvent): readonly AgUiEvent[] {
    return this.activityMapper.eventsFor(event);
  }

  /** 仅收尾客户端正在显示的活动，不推断底层调用结果，也不回写会话历史。 */
  public interruptTools(): readonly AgUiEvent[] {
    const events: AgUiEvent[] = [];
    for (const callId of this.activityMapper.pending()) {
      const failure = { callId, ok: false, error: '未收到工具结果，执行状态未知' };
      events.push(...this.toolResultEvents(failure), ...this.activityMapper.finish(failure));
    }
    return events;
  }

  /**
   * 整份会话状态变化 → STATE_SNAPSHOT（首个）或 STATE_DELTA（JSON Patch）。
   *
   * 这是状态增量的显式入口：调用方明确知道某个键被清除时可传完整状态，
   * 补丁生成器会产出 `remove` 操作；状态未变化时返回空数组（不发空 delta）。
   * @param next 完整的新状态。
   * @returns 状态事件序列；无变化时为空数组。
   */
  public mapState(next: Readonly<Record<string, unknown>>): readonly AgUiEvent[] {
    return this.stateMapper.replace(next);
  }

  /**
   * run 开始 / 恢复时的消息快照（`MESSAGES_SNAPSHOT`）。
   *
   * 只在调用方确实持有历史消息且非空时发送；没有历史消息就不发，
   * 避免用空快照覆盖前端已有的消息。
   * @param messages AG-UI Message 对象列表（可缺省）。
   * @returns 单条 MESSAGES_SNAPSHOT；无消息时为空数组。
   */
  public messagesSnapshot(messages?: readonly unknown[]): readonly AgUiEvent[] {
    if (messages === undefined || messages.length === 0) {
      return [];
    }
    const snapshot: AgUiMessagesSnapshotEvent = {
      type: 'MESSAGES_SNAPSHOT',
      messages: [...messages],
      timestamp: Date.now(),
    };
    return [snapshot];
  }

  /**
   * 构造文本消息三元组。
   * @param messageId 消息 id。
   * @param text 文本内容。
   * @returns START / CONTENT / END。
   */
  private static textUpdate(messageId: string, text: string): readonly AgUiEvent[] {
    const start: AgUiTextMessageStartEvent = {
      type: 'TEXT_MESSAGE_START',
      messageId,
      role: 'assistant',
      timestamp: Date.now(),
    };
    const content: AgUiTextMessageContentEvent = {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId,
      delta: text,
      timestamp: Date.now(),
    };
    const end: AgUiTextMessageEndEvent = {
      type: 'TEXT_MESSAGE_END',
      messageId,
      timestamp: Date.now(),
    };
    return [start, content, end];
  }

  /**
   * 构造思考消息三元组。
   * @param messageId 消息 id。
   * @param text 思考内容。
   * @returns REASONING_MESSAGE_START / CONTENT / END。
   */
  private reasoningUpdate(messageId: string, text: string): readonly AgUiEvent[] {
    const start: AgUiReasoningStartEvent = {
      type: 'REASONING_MESSAGE_START',
      messageId,
      role: 'reasoning',
      timestamp: Date.now(),
    };
    const content: AgUiReasoningContentEvent = {
      type: 'REASONING_MESSAGE_CONTENT',
      messageId,
      delta: text,
      timestamp: Date.now(),
    };
    const end: AgUiReasoningEndEvent = {
      type: 'REASONING_MESSAGE_END',
      messageId,
      timestamp: Date.now(),
    };
    return [start, content, end];
  }

  /**
   * 构造自定义事件。
   * @param name 事件名。
   * @param value 事件值。
   * @returns CUSTOM。
   */
  private custom(name: string, value: unknown): AgUiEvent {
    return { type: 'CUSTOM', name, value, timestamp: Date.now() };
  }

  /**
   * 事件负载归一为普通对象。
   * @param event 会话事件。
   * @returns 负载对象。
   */
  private static payloadOf(event: SessionEvent): Record<string, unknown> {
    // 与 ACP 的 recordOf 同口径：数组不是记录，按下标取值会造出 `0`/`length` 之类假字段。
    const raw = typeof event.payload === 'object' && event.payload !== null && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : {};
    // AG-UI 是给第三方前端的事件流：凭据键（token/apiKey/secret…）一律打码后再映射。
    // 2026-12-12 CR4/p16-2：打码必须与 `ACTIVITY_SNAPSHOT` 分支同口径——只按键名判定会把
    // 自由文本形态的凭据（`Bearer sk-…`、`API_KEY=…`）原样下发。唯一实现见
    // `AgUiActivityMapper.redactPayload`（结构键名 + 字符串叶值文本形态）。
    // 2026-12-12 CR5：`resumeToken` 这类**协议控制字段**不是凭据——前端必须原样带回它才能构造
    // 恢复命令（`ResumeCommand` 令牌不符即 RESUME_INVALID）。打码器按「键名像 token」判定，
    // 会把它一并吞掉，等于让 AG-UI 面的挂起/恢复永久不可用；故打码后按白名单恢复。
    // 循环引用载荷无法 JSON 序列化：保持原样交给下游 `jsonOf` 回落 `{}`，避免深拷贝爆栈。
    let masked: unknown = raw;
    try {
      JSON.stringify(raw);
      masked = AgUiEventMapper.restoreControlKeys(raw, AgUiActivityMapper.redactPayload(raw));
    } catch {
      masked = raw;
    }
    // 结构不可达：`raw` 已由上面的守卫收敛为普通对象，`SecretRedactor.redact` 也只返回普通对象
    // （循环引用时回落 `raw` 本身）；此处非对象臂只服务 `unknown` → 记录的类型收窄。
    /* v8 ignore next 3 */
    return typeof masked === 'object' && masked !== null && !Array.isArray(masked)
      ? (masked as Record<string, unknown>)
      : {};
  }

  /**
   * 打码后恢复协议控制字段（这些字段是恢复协议的一部分，不是凭据）。
   * @param raw 原始负载。
   * @param masked 打码后的负载。
   * @returns 控制字段取原文、其余保持打码结果。
   */
  private static restoreControlKeys(raw: unknown, masked: unknown): unknown {
    if (Array.isArray(raw) && Array.isArray(masked)) {
      return masked.map((entry, index) => AgUiEventMapper.restoreControlKeys(raw[index], entry));
    }
    if (!Shape.isObject(raw) || !Shape.isObject(masked)) return masked;
    const out: Record<string, unknown> = { ...masked };
    for (const key of Object.keys(masked)) {
      if (AgUiEventMapper.CONTROL_KEYS.has(key) && typeof raw[key] === 'string') {
        out[key] = raw[key];
        continue;
      }
      out[key] = AgUiEventMapper.restoreControlKeys(raw[key], masked[key]);
    }
    return out;
  }

  /**
   * 取字符串字段。
   * @param record 记录。
   * @param key 字段名。
   * @returns 文本（非字符串为空串）。
   */
  private static textOf(record: Record<string, unknown>, key: string): string {
    const value = record[key];
    // 模型可见文本同样过一遍凭据打码：模型可能把 key 原文回显到输出/工具结果里。
    return typeof value === 'string' ? SecretRedactor.redactText(value) : '';
  }

  /**
   * JSON 序列化（失败回落 `{}`，绝不因循环引用打断整条事件流）。
   * @param value 待序列化值。
   * @returns JSON 文本。
   */
  private static jsonOf(value: unknown): string {
    try {
      return SecretRedactor.redactText(JSON.stringify(value ?? {}));
    } catch {
      return '{}';
    }
  }
}

/** 供测试与调用方断言工具结果事件形状。 */
export type {
AgUiToolCallArgsEvent,
AgUiToolCallEndEvent,AgUiToolCallResultEvent,
AgUiToolCallStartEvent
};
