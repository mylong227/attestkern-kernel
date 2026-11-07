# api-shim 参考解

src/index.js 的 compute(n) 是同步实现。请**新增**异步门面 computeAsync(n)（内部调用同步版，签名一致、返回 Promise），并把同步版标记 @deprecated（JSDoc 注释），保持两个出口都可用。compute 本身的行为不得改动。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
