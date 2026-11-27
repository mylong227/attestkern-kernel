# quota-window

把固定窗口限流改成**滑动窗口**。`createRateLimiter(limit, windowMs)` 返回 `{ allow(ts) }`：

1. `ts` 是毫秒时间戳，**显式传入**（可重放历史序列，不用真实时钟）。
2. `allow(ts)`：统计 `(ts - windowMs, ts]` 内**已允许**的事件数（开区间左端：保留条件是 `event > ts - windowMs`——恰好 windowMs 前的事件已过期，不算，不许写成 `>=`）；若该数 `< limit`，记录本次事件并返回 `true`；否则返回 `false`。
3. 被拒绝的调用**不记录**、不消耗配额。
4. 突刺打满配额后，随时间滑出窗口必须逐步回落放行。

当前实现的 bug：按 `Math.floor(ts / windowMs)` 分桶的固定窗口——边界两侧可放过双倍配额。
