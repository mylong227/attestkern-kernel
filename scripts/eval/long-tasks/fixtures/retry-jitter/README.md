# retry-jitter

`retryWithBackoff(fn, options)`：fn 是返回 Promise 的工厂。options：

- `maxAttempts`（≥1）：总尝试次数（含首次）。
- `baseDelayMs`：退避基准。
- `seed`：抖动种子。
- `sleep`（可选）：注入 `async (ms) => void`（测试注入假时钟用）；缺省用 setTimeout 实现。

语义：

1. 先直接尝试 `fn()`；失败后，第 n 次重试（n = 1,2,…，即第 n+1 次尝试前）延迟
   `baseDelayMs * 2^(n-1) * (1 + jitter_n)`，jitter_n 由 `mulberry32(seed)` **依次**产出（每用一次取序列下一个值）。
2. **同 seed 两次运行的延迟序列必须逐次完全相同**（确定性可复现）——不许用 Math.random。
3. 全部 maxAttempts 次失败：抛**最后一次尝试的原始错误对象**（引用与消息都不变，不许包装成新错误）。
4. 中途成功：返回该次结果，不再重试、不再等待。
5. 还必须导出 `mulberry32` 本身（32 位种子 → `() => [0,1)` 的伪随机流）。

当前实现的 bug：失败立即重试（无退避）、用 Math.random（不可复现）、用尽后抛 generic 新错误。
