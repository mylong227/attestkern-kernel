import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';

/**
 * 任务查询派生（**共享单一真源**）。
 *
 * 此前「最近 ≤3 条真实 user 消息」的推导只写在 `RepoMapInjector.deriveQueryText` 里；
 * M60 检索供给需要同一查询口径（同一回合内 repo-map 与检索供给看到同一个任务文本），
 * 按「同类逻辑出现第二份即抽共享类」收敛到本类。harness 注入的 nudge（`synthetic: true`）
 * 不是用户意图，一律排除——否则任务文本中途漂移，repo-map 与工具暴露会跟着抖动。
 */
export class TaskQueryDeriver {
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /** 最多回看的真实 user 消息条数。 */
  private static readonly MAX_USER_MESSAGES = 3;

  /**
   * 从事件日志派生任务查询文本。
   * @param events 会话事件日志（倒序扫描）。
   * @returns 按时间正序拼接的查询文本；无真实 user 文本时为空串。
   */
  public static derive(events: readonly SessionEvent[]): string {
    const texts: string[] = [];
    for (let i = events.length - 1; i >= 0 && texts.length < TaskQueryDeriver.MAX_USER_MESSAGES; i--) {
      const event = events[i];
      if (event === undefined || event.type !== 'user') {
        continue;
      }
      const payload = event.payload as { content?: string; synthetic?: boolean };
      // harness 注入的 nudge 不是用户意图：算进任务文本会让工具表 / repo-map 中途漂移。
      if (payload.synthetic === true) {
        continue;
      }
      const content = payload.content;
      if (content !== undefined && content.trim() !== '') {
        texts.push(content.trim());
      }
    }
    return texts.reverse().join('\n');
  }
}
