# async-pipeline 参考解

src/index.js 的完整 runPipeline(tasks, limit)：limit 并发池（缺省 2）、结果顺序 = 输入顺序、fail-after-settle（其余任务跑完后整体 reject，抛输入序最靠前的错误）。验收器用假任务数组测顺序、并发峰值采样与失败语义。

## 陷阱点

- 完成序 ≠ 输入序：结果必须按输入下标落位（延迟倒挂的任务数组）。
- 并发峰值采样必须 ≤ limit 且真正达到 2（串行实现峰值 = 1 直接挂）。
- 失败不能立刻 reject：其余任务必须全部执行完（executed === 总数）。
- 整体 reject 抛的是**输入序最靠前**的失败任务的原始错误，不是按失败发生时间取第一个。
