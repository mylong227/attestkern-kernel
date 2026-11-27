# retry-jitter 参考解

src/index.js 的完整 retryWithBackoff + mulberry32：指数退避（第 n 次重试 = baseDelayMs * 2^(n-1) * (1 + jitter_n)）、jitter 由 mulberry32(seed) 依次产出、可注入 sleep 假时钟、用尽后抛最后一次原始错误。验收器注入假时钟断言延迟序列。

## 陷阱点

- 同 seed 两次运行的延迟序列必须逐次完全相同——Math.random 写法直接挂。
- 延迟必须落在 [base*2^(n-1), base*2^n) 区间且确实带抖动（恒等于裸退避也挂）。
- 用尽 maxAttempts 后抛最后一次尝试的原始错误对象（引用相等），不是 generic 新错误。
- 首次成功不等待（零延迟）；中途成功返回该次结果。
