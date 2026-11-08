/**
 * 工具调用 / 结果配对的唯一实现（2026-11-08 审计 P2）。
 *
 * ## 为什么收敛
 *
 * `callId -> name` 映射、`tool_result` 配对与 `ok` 口径曾在四处各写一遍，且已漂移：
 *  - {@link EvidenceLedger.summarize}：整段切片、`ok === true` 才算成功、按**工具名**去重；
 *  - `StepRunner.collectToolResults`：整段历史**逆序**扫描、只认本步 callId、`ok === true`；
 *  - `LongHorizonCoordinator.toolFailuresOf`：整段切片、`ok === false` 才算失败、名缺省 `'unknown'`；
 *  - `InterruptedToolCalls.pendingOf`：整段切片、只找**没有结果**的调用、空 callId 不算配对键。
 *
 * 四处共享的**同一件事**是「一次切片内的调用/结果配对索引」；差异（切片范围、成功/失败口径、
 * 名字缺省值）是各家语义，留在调用点。本类只做索引与确定性查询，不做任何 I/O、不改入参、
 * 不按时间重排：同一份事件切片永远得到同一份查询结果。
 *
 * ## 配对键
 *
 * 只有**字符串 callId** 参与配对；非字符串 / 缺失一律视为「无法配对」（结果仍逐条保留，
 * 因为失败计数口径要看得见它们）。空串 `''` 是合法字符串键（`LongHorizonCoordinator` 与
 * `EvidenceLedger` 都按「键存在」统计它），但 `pending()` 不返回它——空 callId 无法回写成
 * 补录结果，`InterruptedToolCalls` 旧实现同样忽略空串。
 *
 * ## 重复 callId
 *
 * 调用侧：同一 callId 的重复事件聚合为**一条**，名字取最后一次**带名字**的调用事件，
 * 条数由 {@link ToolCallEntry.occurrences} 如实上报（不静默吞掉漂移）。
 * 结果侧：逐条保留；`pairs()` 取**首条**配对结果（`ToolCallStager` 的「记录即配对」不变量下
 * 一条调用只有一条结果），后续重复由 {@link ToolCallPairs.duplicateResultCount} 计数上报。
 *
 * `rollback` 墓碑事件（类型为 `rollback`）**不参与配对**（契约见 `EventType.rollback`）：
 * 它既不是 `tool_call` 也不是 `tool_result`，本类只按事件类型索引，故墓碑永远不会伪造成结果。
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';

/** 一条工具调用（同一 callId 的重复事件已聚合）的结构化视图。 */
export interface ToolCallEntry {
  /** 配对键（字符串，可能为空串）。 */
  readonly callId: string;
  /** 工具名：最后一次**带名字**的调用事件所给；`undefined` 表示该 callId 从未带过名字。 */
  readonly name: string | undefined;
  /** 首次出现的事件下标（切片内升序 = 模型顺序）。 */
  readonly index: number;
  /** 同一 callId 的调用事件条数（> 1 表示日志里出现了重复 id，如实上报）。 */
  readonly occurrences: number;
}

/** 一条工具结果事件的结构化视图（逐条保留，不与调用是否配对挂钩）。 */
export interface ToolResultEntry {
  /** 配对键；`payload.callId` 非字符串或缺失时为 `undefined`（无法配对）。 */
  readonly callId: string | undefined;
  /** 严格成功口径：`payload.ok === true`（其余一律不算成功）。 */
  readonly ok: boolean;
  /** 严格失败口径：`payload.ok === false`（`undefined` / 非布尔值两者皆 false）。 */
  readonly failed: boolean;
  /** 输出文本（非字符串或缺失归 `''`）。 */
  readonly output: string;
  /** 事件下标。 */
  readonly index: number;
}

/** 一条配对记录：`result === undefined` 即「有调用、无结果」的悬空调用。 */
export interface ToolCallPair {
  /** 调用侧视图。 */
  readonly call: ToolCallEntry;
  /** 首条配对结果（重复结果不在此处）。 */
  readonly result: ToolResultEntry | undefined;
}

/** 调用 / 结果配对索引（纯查询；构造即快照，不随后续事件变化）。 */
export class ToolCallPairs {
  /** 调用聚合视图（按首次出现顺序）。 */
  private readonly callEntries: readonly ToolCallEntry[];
  /** 首条配对结果（按 callId）。 */
  private readonly firstResultById: ReadonlyMap<string, ToolResultEntry>;
  /** 全部结果事件（按事件顺序，含重复与无法配对的条目）。 */
  private readonly resultEntries: readonly ToolResultEntry[];
  /** 带名字的调用（callId -> 最后一次带名字的 name）。 */
  private readonly namedIds: ReadonlyMap<string, string>;
  /** 同一 callId 出现第二条及以后结果的条数（如实上报，供审计/测试观察）。 */
  private readonly duplicates: number;

  /**
   * @param callEntries 调用聚合视图（按首次出现顺序）。
   * @param firstResultById 首条配对结果（按 callId）。
   * @param resultEntries 全部结果事件（按事件顺序）。
   * @param namedIds 带名字的调用（callId -> name）。
   * @param duplicates 重复结果条数。
   */
  private constructor(
    callEntries: readonly ToolCallEntry[],
    firstResultById: ReadonlyMap<string, ToolResultEntry>,
    resultEntries: readonly ToolResultEntry[],
    namedIds: ReadonlyMap<string, string>,
    duplicates: number,
  ) {
    this.callEntries = callEntries;
    this.firstResultById = firstResultById;
    this.resultEntries = resultEntries;
    this.namedIds = namedIds;
    this.duplicates = duplicates;
  }

  /**
   * 索引一段事件切片（一次遍历，O(事件数)）。
   * @param events 事件切片（调用方决定范围：整段历史或 `eventsSinceTurnStart()`）。
   * @returns 配对索引（纯查询对象，不持有入参引用之外的副作用）。
   */
  public static of(events: readonly SessionEvent[]): ToolCallPairs {
    const firstIndex = new Map<string, number>();
    const occurrences = new Map<string, number>();
    const namedIds = new Map<string, string>();
    const resultEntries: ToolResultEntry[] = [];
    const firstResultById = new Map<string, ToolResultEntry>();
    let duplicates = 0;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event === undefined) {
        continue;
      }
      if (event.type === 'tool_call') {
        const payload = ToolCallPairs.payloadOf(event);
        const callId = payload?.['callId'];
        if (typeof callId !== 'string') {
          continue;
        }
        occurrences.set(callId, (occurrences.get(callId) ?? 0) + 1);
        if (!firstIndex.has(callId)) {
          firstIndex.set(callId, index);
        }
        const name = payload?.['name'];
        if (typeof name === 'string') {
          namedIds.set(callId, name);
        }
        continue;
      }
      if (event.type !== 'tool_result') {
        continue;
      }
      const entry = ToolCallPairs.resultOf(event, index);
      resultEntries.push(entry);
      if (entry.callId === undefined) {
        continue;
      }
      if (firstResultById.has(entry.callId)) {
        duplicates += 1;
      } else {
        firstResultById.set(entry.callId, entry);
      }
    }
    const callEntries: ToolCallEntry[] = [];
    for (const [callId, index] of firstIndex) {
      callEntries.push({
        callId,
        name: namedIds.get(callId),
        index,
        occurrences: occurrences.get(callId) ?? 1,
      });
    }
    return new ToolCallPairs(callEntries, firstResultById, resultEntries, namedIds, duplicates);
  }

  /** 调用聚合视图（按首次出现顺序 = 模型顺序）。 */
  public calls(): readonly ToolCallEntry[] {
    return this.callEntries;
  }

  /** 全部结果事件（按事件顺序；含重复与无法配对的条目）。 */
  public results(): readonly ToolResultEntry[] {
    return this.resultEntries;
  }

  /** 调用 + 首条结果（按调用顺序；重复结果被忽略，条数见 {@link duplicateResultCount}）。 */
  public pairs(): readonly ToolCallPair[] {
    return this.callEntries.map((call) => ({
      call,
      result: this.firstResultById.get(call.callId),
    }));
  }

  /**
   * 没有配对结果的调用（按调用顺序；空 callId 不返回，理由见文件头「配对键」）。
   * @returns 悬空调用。
   */
  public pending(): readonly ToolCallEntry[] {
    return this.callEntries.filter(
      (call) => call.callId !== '' && !this.firstResultById.has(call.callId),
    );
  }

  /**
   * 解析 callId 的工具名（只看**调用事件**，与结果成败无关）。
   * @param callId 配对键（`undefined` 直接返回 `undefined`）。
   * @returns 最后一次带名字的调用所给名字；未登记或从未带名字时为 `undefined`。
   */
  public nameOf(callId: string | undefined): string | undefined {
    return callId === undefined ? undefined : this.namedIds.get(callId);
  }

  /** 带名字的调用条数（`EvidenceLedger.hasToolCalls` 的 `calls.size` 口径）。 */
  public namedCallCount(): number {
    return this.namedIds.size;
  }

  /**
   * 非严格成功口径的结果条数：`ok !== true` 一律计入（`EvidenceLedger.failedTools` 口径）。
   *
   * 含无法配对的孤儿结果——旧实现同样把它们计入「有结果但没成功」。
   */
  public nonSuccessCount(): number {
    return this.resultEntries.filter((result) => !result.ok).length;
  }

  /**
   * 严格失败口径的结果条数：`ok === false` 且 callId 为字符串（`toolFailuresOf.count` 口径）。
   *
   * 与 {@link nonSuccessCount} 的差异是**既有语义**：长时程只把显式 `ok:false` 当失败，
   * `ok` 缺省（旧存档）不算。
   */
  public failedCount(): number {
    return this.resultEntries.filter(
      (result) => result.callId !== undefined && result.failed,
    ).length;
  }

  /**
   * 失败工具名（去重、按首次出现顺序；未知调用归 `'unknown'`）。
   *
   * 语义同 `LongHorizonCoordinator.toolFailuresOf`：只看 `ok === false` 且 callId 为字符串的
   * 结果；名字上限由调用方裁剪（`MAX_FAILED_TOOL_NAMES`）。
   * @returns 失败工具名。
   */
  public failedNames(): readonly string[] {
    const names: string[] = [];
    for (const result of this.resultEntries) {
      if (result.callId === undefined || !result.failed) {
        continue;
      }
      const name = this.nameOf(result.callId) ?? 'unknown';
      if (!names.includes(name)) {
        names.push(name);
      }
    }
    return names;
  }

  /**
   * 成功工具名（去重、按首次出现顺序；只认能配到具名调用的 `ok === true` 结果）。
   *
   * 语义同 `EvidenceLedger.successfulTools`：孤儿成功结果（callId 缺失/未知）不算证据。
   * @returns 成功工具名。
   */
  public successfulNames(): readonly string[] {
    const names: string[] = [];
    for (const result of this.resultEntries) {
      if (!result.ok) {
        continue;
      }
      const name = this.nameOf(result.callId);
      if (name !== undefined && !names.includes(name)) {
        names.push(name);
      }
    }
    return names;
  }

  /** 是否存在「成功的具名工具结果」（`EvidenceLedger.hasSuccessfulTool` 口径）。 */
  public hasSuccessfulTool(): boolean {
    return this.successfulNames().length > 0;
  }

  /** 同一 callId 的第二条及以后结果条数（重复结果被 `pairs()` 忽略，此处如实上报）。 */
  public duplicateResultCount(): number {
    return this.duplicates;
  }

  /**
   * 取事件 payload 的只读对象视图（非对象/缺失返回 `undefined`，绝不抛）。
   * @param event 会话事件。
   * @returns payload 对象视图。
   */
  private static payloadOf(event: SessionEvent): Record<string, unknown> | undefined {
    const payload: unknown = event.payload;
    return typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : undefined;
  }

  /**
   * 把一条 `tool_result` 事件投影为结果视图。
   * @param event 会话事件（调用方已确认类型）。
   * @param index 事件下标。
   * @returns 结果视图。
   */
  private static resultOf(event: SessionEvent, index: number): ToolResultEntry {
    const payload = ToolCallPairs.payloadOf(event);
    const callId = payload?.['callId'];
    const ok = payload?.['ok'];
    const output = payload?.['output'];
    return {
      callId: typeof callId === 'string' ? callId : undefined,
      ok: ok === true,
      failed: ok === false,
      output: typeof output === 'string' ? output : '',
      index,
    };
  }
}
