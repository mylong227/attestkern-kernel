# async-race

src/index.js 的 processAll(tasks) 应**按顺序**逐个 await 执行并把每个任务结果追加到 out/order.json（数组，元素 = 任务名），当前用 forEach 并发导致完成顺序乱。改为顺序执行（保持各任务内部延时不变）。
