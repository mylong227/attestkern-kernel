# quota-window 参考解

src/index.js 的完整 createRateLimiter(limit, windowMs)：滑动窗口——保留 (ts-windowMs, ts] 内已允许事件，少于 limit 放行并记录，拒绝不记录。验收器用时间戳序列重放断言每刻 allow/deny。

## 陷阱点

- 窗口边界：恰好 windowMs 前的事件已过期不算（保留条件严格大于 ts-windowMs，写成 >= 挂）。
- 拒绝的调用不记录、不消耗配额（连续 deny 后窗口滑出要能恢复放行）。
- 突刺打满后随时间滑出窗口逐步回落。
- 固定窗口（Math.floor 分桶）在边界两侧可放过双倍配额，与滑动窗口语义不符。
