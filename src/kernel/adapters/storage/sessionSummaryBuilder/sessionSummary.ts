
/**
 * 会话摘要（`sessions.list` 需要的轻量字段）与**纯事件遍历构建器**。
 *
 * ## 为什么单独成模块
 *
 * 同一套摘要口径原本只存在于 `SessionScanCache.parseSummary`（逐行解析）。现在有两个消费者：
 *  1. 列表读取：文件旁路摘要有效时**不再读 `.jsonl`**；
 *  2. 落盘侧：回合结束时把摘要写到 `<session>.jsonl.summary.json`，供下一次列表直读。
 *
 * 口径必须只有一份，否则「列表显示」与「旁路摘要」会各说各话。本模块只依赖**已解析的
 * `SessionEvent`**，不碰文件系统，因此 server 与 adapter 都能用。
 *
 * ## 口径（与历史实现逐字段一致）
 *
 * - `turns`：`user` 事件数；
 * - `label`：首条 `user` 内容前 80 字（无自定义标题时作标签）；
 * - `mock`：`session_meta.model === 'mock'` / `tool_call.callId` 以 `mock_call_` 开头 /
 *   assistant 文案含「模拟模型适配器输出」/ `model` 事件名为 `mock`；
 * - `updatedAt`：最后一条带时间戳事件的时间（ISO 字符串）；
 * - `activeMs`：首末时间跨度减去「>5 分钟且后接 user」的空闲间隔；
 * - `idleGaps`：被剔除的空闲间隔个数。
 */

/** 会话摘要（`list` 需要的字段）。 */
export interface SessionSummary {
  /** 归属工作区（`session_meta.payload.workspace`；老存档可能没有）。 */
  readonly workspace?: string | undefined;
  /** 创建会话时记录的模型名（老存档没有；有 `model` 事件时回填）。 */
  readonly model?: string | undefined;
  /** 是否为 mock/演示会话（判据见模块头）。 */
  readonly mock: boolean;
  /** 首条用户消息前 80 字（无自定义标题时作标签）。 */
  readonly label: string;
  /** 用户回合数。 */
  readonly turns: number;
  /** 最后一条事件的时间戳（ISO 字符串；没有则为空串）。 */
  readonly updatedAt: string;
  /** 有效时长（ms）：首末事件间隔 − 空闲间隔。 */
  readonly activeMs: number;
  /** 被剔除的空闲间隔个数。 */
  readonly idleGaps: number;
}
