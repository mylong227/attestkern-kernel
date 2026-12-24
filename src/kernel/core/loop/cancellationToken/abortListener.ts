import type { CancelReason } from "../../../../foundation/cancelReason.ts";

/**
 * CancellationToken（Agent Loop V2，CancellationToken 树思想，无第三方依赖）。
 *
 * 为什么不用 AbortController：AbortSignal 只能单向 abort 且无 reason 传播树；
 * 这里补齐 ①子令牌级联取消（父取消→全部子取消）②结构化 reason ③throwIfAborted
 * 便捷断言 ④同步回调注册。语义对齐 Node 18+ AbortSignal 的消费者（signal 可直接
 * 透传给 fetch），同时保持无第三方依赖。
 */

/** 取消回调（注册后返回解绑函数）。 */
export type AbortListener = (reason: CancelReason) => void;
