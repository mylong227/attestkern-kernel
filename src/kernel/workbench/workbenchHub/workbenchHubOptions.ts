
/** Hub 选项。 */
export interface WorkbenchHubOptions {
  /** 自建直播缓冲可绑定同步存档身份，跨写入不复用旧增量。 */
  readonly historyToken?: ((sessionId: string) => symbol | undefined) | undefined;
  /** 时钟注入（测试用）；缺省系统时钟。 */
  readonly now?: (() => string) | undefined;
  /** 毫秒时钟注入（LRU 判据，测试用）；缺省 `Date.now`。 */
  readonly nowMs?: (() => number) | undefined;
  /** 每会话内存缓冲上限（超出丢最旧；缺省 10_000 条——约等于超长会话的一天量）。 */
  readonly bufferLimit?: number | undefined;
  /**
   * 全部会话内存缓冲的**总事件条数**上限（缺省 20_000）。
   *
   * 为什么需要（2026-11-10 内存审计）：旧实现只有逐会话上限，会话数本身无上限 ⇒
   * 长驻工作台服务里每个开过的会话都会永久保留最多 `bufferLimit` 条事件，
   * 内存随「历史会话数 × 单会话上限」增长（工具结果正文尤其大）。
   * 现在是**全局硬上限**：超限按最近活动时间淘汰整段缓冲（有订阅者/有挂起提问的会话除外），
   * 若全部会话都活跃则从当前会话缓冲头部丢最旧事件。被淘汰的会话仍留在注册表（`eventCount`
   * 保留），`GET /state` 与 SSE 回放自动回落到 storage 历史。
   */
  readonly maxBufferedEvents?: number | undefined;
  /**
   * 会话注册表上限（缺省 256；2026-11-10 内存审计）。
   *
   * `buffers` 已有全局预算，但 `sessions` 注册表本身只增不减 ⇒ 长驻服务按历史会话数
   * 无界增长。超限淘汰最旧且**空闲**（无缓冲订阅者、无挂起提问）的会话条目（连同其缓冲）；
   * 被淘汰的历史会话仍可经宿主 `discoverSessions` 钩子出现在列表里。
   */
  readonly maxSessions?: number | undefined;
}
