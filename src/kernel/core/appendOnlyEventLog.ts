import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 追加型事件日志：只能追加，不可修改（模型所见即所记）。 */
export class AppendOnlyEventLog {
  /** 会话事件的唯一事实存储（内存态），仅经 append/hydrate 追加。 */
  private readonly events: SessionEvent[] = [];

  /** 失效即重建的冻结快照（M8-P0）：读路径 O(1) 返回引用，消每步 O(n) 浅拷贝。 */
  private snapshotCache: readonly SessionEvent[] | undefined;

  /**
   * 追加一条事件并返回。
   * @param event 要追加的会话事件。
   * @returns 原样返回该事件（便于调用点链式写回）。
   */
  public append(event: SessionEvent): SessionEvent {
    this.events.push(event);
    this.snapshotCache = undefined;
    return event;
  }

  /**
   * 注入历史事件（resume/fork 用，保持追加语义不破坏顺序）。
   * @param events 历史会话事件序列，按原顺序批量追加。
   
   * @returns 无返回值。
   */
  public hydrate(events: readonly SessionEvent[]): void {
    // 逐条追加而不是 `push(...events)`（2026-11-10 审计）：展开实参受引擎调用栈/参数上限约束，
    // 老存档到 ~12 万条时 resume/fork 会在这里抛 `RangeError: Maximum call stack size exceeded`，
    // 且该存档在本进程内永久打不开。逐条 push 是 O(n) 且无上限。
    for (const event of events) {
      this.events.push(event);
    }
    this.snapshotCache = undefined;
  }

  /**
   * 回卷到指定长度（**本类唯一允许的删减操作**，且只有一条合法调用链）。
   *
   * ## 为什么 append-only 的日志仍需要它
   *
   * 「只追加」约束的是**已记录事实不得就地篡改**（模型所见即所记），不是「历史不得撤销」。
   * `CheckpointManager.rollback` 是用户显式要求的**时间旅行**：把会话恢复到某个检查点。
   * 若只改磁盘而内存日志仍是全量，运行中会话的下一步 write-behind 落盘会把回滚**原样覆盖回去**
   * （2026-10-03 登记为 P1 缺陷：`CheckpointManager.rollback` 只改磁盘）。
   * 因此截断必须发生在**内存事实源**上，磁盘与检索索引随之对齐。
   *
   * ## 契约（fail-closed）
   *
   * - `size` 必须是 `[0, 当前长度]` 内的整数：越界或非整数一律抛错，**不静默夹取**——
   *   夹取会把「调用方算错了目标长度」伪装成成功回卷（用户以为回到了检查点 A，实际停在别处）。
   * - `size === 当前长度` 是合法空操作（返回 0）。
   * - 只能**向后**截断；不存在「恢复被截断事件」的接口（要恢复请重新 hydrate）。
   * @param size 截断后保留的事件条数（含第 0..size-1 条）。
   * @returns 被移除的事件条数。
   * @throws Error `size` 不是 `[0, 当前长度]` 内的整数时。
   */
  public rewindTo(size: number): number {
    if (!Number.isInteger(size) || size < 0 || size > this.events.length) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
        `事件日志回卷长度非法：${String(size)}（合法范围 0..${String(this.events.length)} 的整数）`,
      );
    }
    const removed = this.events.length - size;
    if (removed > 0) {
      this.events.length = size;
      this.snapshotCache = undefined;
    }
    return removed;
  }

  /**
   * 被移除区间的全部事件（回卷前取出，供检索索引等派生态同步清理）。
   * @param size 回卷后保留的条数（语义同 {@link AppendOnlyEventLog.rewindTo}）。
   * @returns 将被移除的事件数组（`size >= 长度` 时为空的只读数组）。
   */
  public eventsFrom(size: number): readonly SessionEvent[] {
    return size >= this.events.length ? [] : this.events.slice(Math.max(0, size));
  }

  /**
   * 按类型过滤。
   * @param type 事件类型名（如 'assistant'、'tool_call'）。
   * @returns 该类型的全部事件（保持追加顺序）。
   */
  public byType(type: string): SessionEvent[] {
    return this.events.filter((event) => event.type === type);
  }

  /**
   * 全部事件（只读快照）。
   * @returns 当前日志的浅拷贝数组（外部改动不影响内部状态）。
   */
  public all(): SessionEvent[] {
    return [...this.events];
  }

  /**
   * 全部事件（内部读路径共享快照，M8-P0）。
   *
   * 与 {@link AppendOnlyEventLog.all} 的差别：`all()` 每次浅拷贝（公开契约：外部改动不影响
   * 内部状态）；本方法返回**失效即重建**的冻结共享数组——append/hydrate/rewindTo 时失效，
   * 下次读取懒重建一次。读多写少的每步管线（buildMessages / collectToolResults / 落盘
   * flush / 溯源守卫）每步 5+ 次全量读取，旧实现每次 O(n) 拷贝（6000 事件实测 14.6µs/次，
   * 随会话长度线性放大），现在 O(1) 拿引用，每步至多付一次重建拷贝。
   *
   * 冻结（fail-closed）：误改写立即 TypeError，不会静默污染事实源；消费方全部只读
   * （M8 调研盘点：迭代 / slice / length，无原地改写）。需要可变更副本请用 `all()`。
   * @returns 冻结的事件数组（内容与 `all()` 逐位一致）。
   */
  public snapshot(): readonly SessionEvent[] {
    let cached = this.snapshotCache;
    if (cached === undefined) {
      cached = Object.freeze([...this.events]);
      this.snapshotCache = cached;
    }
    return cached;
  }

  /**
   * 事件总数。
   * @returns 日志内事件条数（含 hydrate 注入的历史）。
   */
  public size(): number {
    return this.events.length;
  }

  /**
   * 最新一条事件。
   * @returns 最后追加的事件；空日志时为 undefined。
   */
  public latest(): SessionEvent | undefined {
    return this.events.at(-1);
  }
  /** 在指定窗口中倒序找最新对话文本，复用同一查找规则。 */
  public lastTextOf(type: 'assistant' | 'user', start = 0): string | undefined {
    for (let i = this.events.length - 1; i >= Math.max(start, 0); i--) {
      const event = this.events[i];
      if (event?.type !== type) continue;
      const payload = event.payload as { content?: string; synthetic?: boolean };
      if (type !== 'user' || !payload.synthetic) return payload.content;
    }
    return undefined;
  }
}
