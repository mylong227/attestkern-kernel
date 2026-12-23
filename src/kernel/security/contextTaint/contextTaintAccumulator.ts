import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { ToolOutputTrust } from "../../util/toolOutputTrust.ts";
import type { ContentTrustTier } from '../../../contracts/ports/security/trustTier.ts';

/** 累加器只负责事件顺序与游标，污点状态及重建由调用方提供。 */
export class ContextTaintAccumulator<T extends {
  observeSystem(content: string): void;
  observe(text: string, tier: ContentTrustTier): void;
}> {
  /** callId → 工具名（结果侧分级查这个名字；跨批次累积）。 */
  private readonly names = new Map<string, string>();
  /** 当前污点状态（收缩重置时整体换新）。 */
  private taint: T;
  /** 已折事件数（= 下一批的起始下标）。 */
  private cursor = 0;

  /**
   * @param initial 初始污点实例（由 ContextTaint.accumulator 私有构造注入——
   *   污点类构造器私有，外部拿不到裸实例，本类是唯一消费方）。
   * @param fresh 收缩重置用的污点工厂（同上）。
   */
  public constructor(
    initial: T,
    private readonly fresh: () => T,
  ) {
    this.taint = initial;
  }

  /**
   * 折叠事件流的新增尾部（幂等于游标：重复喂同一前缀零成本）。
   * @param events 会话事件（按发生序，恒为全量流）。
   * @returns 当前污点状态（内部实例——调用方只读消费，勿跨会话复用）。
   */
  public apply(events: readonly SessionEvent[]): T {
    if (events.length < this.cursor) {
      this.taint = this.fresh();
      this.names.clear();
      this.cursor = 0;
    }
    for (; this.cursor < events.length; this.cursor += 1) {
      const event = events[this.cursor];
      // 结构不可达：游标 < 长度 ⇒ 下标必有值（noUncheckedIndexedAccess 的防御回退）。
      if (event === undefined) continue;
      if (event.type === 'tool_call') {
        const payload = event.payload as { callId?: unknown; name?: unknown } | undefined;
        if (typeof payload?.callId === 'string' && typeof payload?.name === 'string') {
          this.names.set(payload.callId, payload.name);
        }
        continue;
      }
      if (event.type === 'system') {
        const payload = event.payload as { content?: unknown } | undefined;
        if (typeof payload?.content === 'string') this.taint.observeSystem(payload.content);
        continue;
      }
      if (event.type !== 'tool_result') continue;
      const payload = event.payload as {
        callId?: unknown;
        ok?: unknown;
        output?: unknown;
      } | undefined;
      if (payload?.ok !== true || typeof payload?.output !== 'string') continue;
      const name = typeof payload?.callId === 'string' ? this.names.get(payload.callId) : undefined;
      if (name === undefined) continue;
      this.taint.observe(payload.output, ToolOutputTrust.fromToolName(name));
    }
    return this.taint;
  }
}
