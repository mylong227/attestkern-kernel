
/**
 * Anthropic Messages API 的**滚动缓存断点**规划器。
 *
 * 动机（缺口修复）：仓库原先只在 `system` 上打了一个 `cache_control: {type:'ephemeral'}`
 * 断点——Anthropic 的提示缓存是**前缀缓存**，可复用区间是「最后一个断点之前的所有内容」。
 * 单一 system 断点意味着多轮会话里**每一轮新追加的 user/assistant 往返都不在可复用区间内**，
 * 长会话的增量前缀永远重算、重付费。Anthropic 允许**每个请求最多 4 个断点**，
 * 故正确形态是「system 一个 + 最近若干轮的 user 消息若干个」的**滚动窗口**：
 * 第 N 轮打在第 N-1 轮的 user 消息上的断点，到第 N+1 轮就成了命中区间的一部分。
 *
 * 本类只做**纯函数式**的位置规划（给定 system + wire messages ⇒ 决策），
 * 不做网络、不碰 fetch，因此可无第三方依赖单测；`anthropicModel` 只负责把结果拼进请求体。
 *
 * 三条硬约束（均有单测）：
 *  1. 断点总数 ≤ 4（Anthropic 上限），system 优先保位，其余名额给**最近**的轮次；
 *  2. 不在轮次不足时乱打断点（首轮只有 1 条 user 消息时**不打**消息断点——
 *     首轮没有任何可复用前缀，打了也只是白占额度）；
 *  3. 断点只落在**非空 text block** 上，避免生成 `cache_control` 挂在空内容上的非法结构。
 */

/** wire 层 content block 的最小结构（只声明本类需要读取的字段）。 */
export type AnthropicWireBlock = Record<string, unknown>;
