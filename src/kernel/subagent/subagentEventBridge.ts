import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';

/**
 * @beta
 * 子会话事件桥：内部收集轨迹，不向父观测流广播。
 *
 * 子智能体一次运行可能产生数十条事件，逐条灌进父事件流会淹没主会话且污染上下文；
 * 改为内部收集后随结果一并返回，既保留完整审计轨迹，又保持主会话清爽。
 */
export class SubagentEventBridge implements EventPort {
  /**
   * 单个子代理收集的事件上限（2026-11-10 内存审计）。
   *
   * 子代理 `maxSteps` 缺省 0（不限步），事件数随运行时长无界；桥接数组只增不减会把
   * 长跑子代的全量事件永久留在父进程。超限丢最旧并计数（`dropped` 可观测）。
   */
  public static readonly MAX_EVENTS = 10_000;

  /** 端口名：子会话事件桥（subagent-bridge）。 */
  public readonly name = 'subagent-bridge';

  private readonly collected: SessionEvent[] = [];
  private dropped = 0;

  /** 收集事件（不转发；超上限丢最旧）。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    if (this.collected.length >= SubagentEventBridge.MAX_EVENTS) {
      this.collected.shift();
      this.dropped += 1;
    }
    this.collected.push(event);
  }

  /** 收集到的全部事件。 */
  public events(): readonly SessionEvent[] {
    return [...this.collected];
  }

  /** 事件条数（观测用）。 */
  public size(): number {
    return this.collected.length;
  }

  /** 因上限被丢弃的事件条数（观测用）。 */
  public droppedCount(): number {
    return this.dropped;
  }
}
