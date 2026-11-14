/**
 * 会话状态投影（m6-workbench-bridge 的「现呈」核心）。
 *
 * `SessionEvent[] → WorkbenchState`：**纯静态、确定性**——UI 渲染所需的全部视图状态
 * （消息流、工具结果、待办、计划、用量、回滚说明、挂起提问）一次投影到位，
 * 前端零事件语义知识。同输入两次投影逐字节相同（同 M5 判据纪律）。
 *
 * 投影口径（与 `contextAssembler` 的模型面互补，这是**人看**的面）：
 *  - `user` / `assistant` / `system` → 消息（reasoning 挂到紧随的 assistant）；
 *  - `tool_call` 只登记 callId→工具名；`tool_result` 出结果时合成 tool 消息（带 ok / 文件名）；
 *  - `question` → 提示性 notice（live 的 pendingAsk 由 hub 提供，事件流里不推断）；
 *  - `todo` / `plan` / `model`(用量) / `turn_diff` / `rollback` → 各自的聚合字段；
 *  - 压缩游标（`OMNI_COMPACTION_V1` 前缀的 system）是内部记账，投影剔除——与模型面同一处理；
 *    检索供给审计（`OMNI_RETRIEVAL_V1`，M60）同型剔除。
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { COMPACTION_MARKER } from '../../contracts/ports/context/compactionMarker.ts';
import { RETRIEVAL_SUPPLY_MARKER } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { PendingAsk } from './workbenchHub.ts';

/** 投影后的单条消息（kind 区分对话消息 / 工具结果 / 系统提示）。 */
export interface WorkbenchMessage {
  readonly seq: number | undefined;
  readonly kind: 'message' | 'tool' | 'notice';
  /** kind='message' 时的角色。 */
  readonly role?: 'user' | 'assistant' | 'system';
  /** kind='tool' 的字段。 */
  readonly toolName?: string;
  readonly callId?: string;
  readonly ok?: boolean;
  /** true = 工具已发起、结果未回（UI 呈现「运行中」）；结果到达后为 undefined。 */
  readonly pending?: boolean;
  readonly files?: readonly string[];
  /** kind='notice' 的说明文本。 */
  readonly text?: string;
  readonly content: string;
  readonly reasoning?: string;
  readonly timestamp: string;
}

/** 投影后的会话状态（UI 的一次 render 输入）。 */
export interface WorkbenchState {
  readonly sessionId: string;
  readonly startedAt?: string | undefined;
  readonly lastSeq?: number | undefined;
  readonly messages: readonly WorkbenchMessage[];
  readonly todos: readonly { content: string; status: string }[];
  readonly plan: unknown;
  /** 模型用量事件的原始 payload（{usage, modelName?…}），聚合口径由 UI 决定。 */
  readonly usage: readonly unknown[];
  readonly turnDiffs: readonly string[];
  readonly pendingAsk?: PendingAsk | undefined;
}

/** 投影层 UI 标签（由宿主注入；浏览器 bundle 不内置任何自然语言文案）。 */
export interface ProjectSessionLabels {
  /** 工具结果缺少 callId 时的占位名。 */
  readonly unknownTool: string;
  /** question 事件的提示文本。 */
  readonly modelQuestion: string;
  /** rollback 事件无 note 时的默认文本。 */
  readonly rollbackDefault: string;
  /** rollback 失败标记。 */
  readonly rollbackFailed: string;
  /** rollback 成功标记。 */
  readonly rollbackSucceeded: string;
}

/** 未注入标签时的中性值（空串不是文案；宿主应通过 {@link SessionProjector.project} 注入）。 */
const EMPTY_LABELS: ProjectSessionLabels = {
  unknownTool: '',
  modelQuestion: '',
  rollbackDefault: '',
  rollbackFailed: '',
  rollbackSucceeded: '',
};

/** 会话投影领域类（纯静态：人面投影与事件流合并的唯一实现）。 */
export class SessionProjector {
  private constructor() {}

  /** 压缩游标前缀（内部记账，与人无关——见 contextAssembler 投影层同一剔除）。 */

  /** 事件 seq（旧存档可能无 seq）。 */
  private static seqOf(event: SessionEvent): number | undefined {
    return event.seq;
  }

  /** contentOf：payload.content（事件工厂的统一形状）。 */
  private static contentOf(event: SessionEvent): string {
    const payload = event.payload as { content?: unknown };
    return typeof payload.content === 'string' ? payload.content : '';
  }

  /**
   * 把会话事件流投影为 UI 状态。
   * @param events 会话事件（按事件序；storage.load 或 hub.eventsOf 皆可）。
   * @param pendingAsk live 挂起提问（hub.pendingAsk(sessionId)；无则 undefined）。
   * @param labels 宿主注入的 UI 标签（缺省中性空串；`workbenchServer` 从 KernelTexts 取）。
   * @returns 确定性的视图状态。
   */
  public static project(
    events: readonly SessionEvent[],
    pendingAsk?: PendingAsk | undefined,
    labels: ProjectSessionLabels = EMPTY_LABELS,
  ): WorkbenchState {
    const messages: WorkbenchMessage[] = [];
    const toolNames = new Map<string, string>();
    const pendingCalls = new Map<string, { seq: number | undefined; name: string; timestamp: string }>();
    let todos: WorkbenchState['todos'] = [];
    let plan: unknown = null;
    const usage: unknown[] = [];
    const turnDiffs: string[] = [];
    let startedAt: string | undefined;
    let lastSeq: number | undefined;
    let pendingReasoning: string | undefined;

    const pushMessage = (message: WorkbenchMessage): void => {
      messages.push(message);
    };

    for (const event of events) {
      if (startedAt === undefined) startedAt = event.timestamp;
      const seq = SessionProjector.seqOf(event);
      if (seq !== undefined) lastSeq = seq;
      switch (event.type) {
        case 'user':
          pushMessage({ seq, kind: 'message', role: 'user', content: SessionProjector.contentOf(event), timestamp: event.timestamp });
          break;
        case 'assistant': {
          const reasoning = pendingReasoning;
          pendingReasoning = undefined;
          pushMessage({
            seq,
            kind: 'message',
            role: 'assistant',
            content: SessionProjector.contentOf(event),
            ...(reasoning !== undefined ? { reasoning } : {}),
            timestamp: event.timestamp,
          });
          break;
        }
        case 'reasoning':
          // 思考文本挂在紧随的 assistant 上（与模型面投影同策略；没有下一条就随该轮 assistant 丢失——
          // UI 需要逐条 reasoning 时消费原始事件流）。
          pendingReasoning = SessionProjector.contentOf(event);
          break;
        case 'system': {
          const content = SessionProjector.contentOf(event);
          if (content.startsWith(COMPACTION_MARKER)) break; // 内部记账不进人面
          if (content.startsWith(RETRIEVAL_SUPPLY_MARKER)) break; // 检索供给审计（M60）同型：机读留证不进人面
          pushMessage({ seq, kind: 'message', role: 'system', content, timestamp: event.timestamp });
          break;
        }
        case 'tool_call': {
          const payload = event.payload as { callId?: string; name?: string };
          if (typeof payload.callId === 'string' && typeof payload.name === 'string') {
            toolNames.set(payload.callId, payload.name);
            pendingCalls.set(payload.callId, { seq, name: payload.name, timestamp: event.timestamp });
          }
          break;
        }
        case 'tool_result': {
          const payload = event.payload as {
            callId?: string;
            ok?: boolean;
            output?: string;
            error?: string;
            files?: readonly { name?: string }[];
          };
          const callId = typeof payload.callId === 'string' ? payload.callId : undefined;
          if (callId !== undefined) pendingCalls.delete(callId);
          const files = Array.isArray(payload.files)
            ? payload.files.map((f) => (typeof f?.name === 'string' ? f.name : '')).filter((n) => n !== '')
            : undefined;
          pushMessage({
            seq,
            kind: 'tool',
            ...(callId !== undefined ? { callId } : {}),
            toolName: callId !== undefined ? toolNames.get(callId) ?? callId : labels.unknownTool,
            ok: payload.ok === true,
            content: typeof payload.output === 'string' ? payload.output : '',
            ...(typeof payload.error === 'string' ? { text: payload.error } : {}),
            ...(files !== undefined && files.length > 0 ? { files } : {}),
            timestamp: event.timestamp,
          });
          break;
        }
        case 'question': {
          // 提问的 live 状态由 hub 权威提供；事件流里只留痕迹（答案经 ask_user 的 tool_result 可见）。
          pushMessage({
            seq,
            kind: 'notice',
            text: labels.modelQuestion,
            content: JSON.stringify((event.payload as { questions?: unknown }).questions ?? null),
            timestamp: event.timestamp,
          });
          break;
        }
        case 'todo': {
          const payload = event.payload as { todos?: { content: string; status: string }[] };
          if (Array.isArray(payload.todos)) todos = payload.todos;
          break;
        }
        case 'plan':
          plan = event.payload;
          break;
        case 'model':
          usage.push(event.payload);
          break;
        case 'turn_diff': {
          const payload = event.payload as { diff?: unknown };
          if (typeof payload.diff === 'string') turnDiffs.push(payload.diff);
          break;
        }
        case 'rollback': {
          const payload = event.payload as { note?: unknown; ok?: unknown };
          pushMessage({
            seq,
            kind: 'notice',
            text: typeof payload.note === 'string' ? payload.note : labels.rollbackDefault,
            content: payload.ok === false ? labels.rollbackFailed : labels.rollbackSucceeded,
            timestamp: event.timestamp,
          });
          break;
        }
        default:
          // session_meta 等元事件不进人面。
          break;
      }
    }

    // 仍在 pending 的工具调用（已发起、结果未回）：live 呈现「运行中」——真实 UI 必需，
    // 否则长任务期间消息流看起来像卡死。追加在尾部（它们就是最新发生的事）。
    SessionProjector.appendPendingCalls(messages, pendingCalls);

    return {
      sessionId: events[0]?.sessionId ?? '',
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(lastSeq !== undefined ? { lastSeq } : {}),
      messages,
      todos,
      plan,
      usage,
      turnDiffs,
      ...(pendingAsk !== undefined ? { pendingAsk } : {}),
    };
  }

  /**
   * 把仍在 pending 的工具调用追加到消息尾部（live「运行中」呈现）。
   * @param messages 消息输出数组。
   * @param pendingCalls 未回结果的工具调用表。
   */
  private static appendPendingCalls(
    messages: WorkbenchMessage[],
    pendingCalls: ReadonlyMap<string, { seq: number | undefined; name: string; timestamp: string }>,
  ): void {
    for (const [callId, call] of pendingCalls) {
      messages.push({
        seq: call.seq,
        kind: 'tool',
        callId,
        toolName: call.name,
        pending: true,
        content: '',
        timestamp: call.timestamp,
      });
    }
  }

  /**
   * 合并历史（storage）与实时（hub 缓冲）事件流，按 event.id 去重、保持事件序。
   * @param history storage.load 的历史事件。
   * @param live hub 缓冲的实时事件。
   * @returns 去重后的合并流（history 在前、live 补后）。
   */
  public static mergeEvents(
    history: readonly SessionEvent[],
    live: readonly SessionEvent[],
  ): readonly SessionEvent[] {
    const seen = new Set<string>();
    const out: SessionEvent[] = [];
    for (const event of [...history, ...live]) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      out.push(event);
    }
    return out;
  }
}
