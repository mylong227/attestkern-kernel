# async-pipeline

实现 `runPipeline(tasks, limit)`（src/index.js 导出）：tasks 是「返回 Promise 的工厂函数」数组（`task = () => Promise`）。

1. 并发池：同时运行的任务数不得超过 `limit`（缺省 2，且不超过任务数）；有任务结束就补位下一个，直到全部跑完。
2. 结果顺序：返回与输入等长的数组，`results[i] === await tasks[i]()`——**顺序等于输入顺序，与完成顺序无关**。
3. fail-after-settle：任一任务 reject 时，**其余任务仍要全部跑完**（不许让后续任务不再执行），然后整体 reject；抛出的错误是**输入序最靠前**的失败任务的原始错误。

当前实现是串行 for-await（limit 形同虚设），且遇到失败立即 reject——都不符合上述语义。
