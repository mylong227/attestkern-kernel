import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { runPipeline } = require2("./src/index.js");

// 1) 结果顺序 === 输入顺序（完成顺序故意倒挂：后面的任务先完成）。
const makeTask = (i, ms) => async () => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return i * 10;
};
const results1 = await runPipeline(
  [makeTask(0, 60), makeTask(1, 40), makeTask(2, 20), makeTask(3, 10), makeTask(4, 5)],
  2,
);
if (JSON.stringify(results1) !== JSON.stringify([0, 10, 20, 30, 40])) {
  throw new Error("结果顺序必须等于输入顺序：" + JSON.stringify(results1));
}

// 2) 并发峰值采样：必须 ≤ limit 且真正达到 2（串行实现峰值 = 1）。
let active = 0;
let peak = 0;
const makeTracked = (i, ms) => async () => {
  active += 1;
  if (active > peak) peak = active;
  await new Promise((resolve) => setTimeout(resolve, ms));
  active -= 1;
  return i;
};
const tasks2 = [makeTracked(0, 30), makeTracked(1, 30), makeTracked(2, 30), makeTracked(3, 30), makeTracked(4, 30)];
await runPipeline(tasks2, 2);
if (peak > 2) throw new Error("并发峰值不得超过 limit=2，实际 " + String(peak));
if (peak < 2) throw new Error("应当真正并发（峰值=2），实际峰值 " + String(peak) + "（串行实现）");

// 3) fail-after-settle：任务 2、4 失败，其余全部跑完，整体 reject 输入序最靠前的错误。
let executed = 0;
const makeFailTask = (i) => async () => {
  executed += 1;
  await new Promise((resolve) => setTimeout(resolve, (5 - i) * 10));
  if (i === 2) throw new Error("boom-2");
  if (i === 4) throw new Error("boom-4");
  return i;
};
let caught = null;
try {
  await runPipeline([makeFailTask(0), makeFailTask(1), makeFailTask(2), makeFailTask(3), makeFailTask(4)], 2);
} catch (error) {
  caught = error;
}
if (caught === null) throw new Error("有失败必须整体 reject");
if (caught.message !== "boom-2") {
  throw new Error("应抛输入序最靠前的失败错误 boom-2，实际 " + String(caught.message));
}
if (executed !== 5) throw new Error("其余任务必须全部跑完（fail-after-settle），实际执行 " + String(executed) + "/5");

// 4) limit=1 退化串行也可用。
const r4 = await runPipeline([async () => "a", async () => "b"], 1);
if (r4.join(",") !== "a,b") throw new Error("limit=1 应可用：" + JSON.stringify(r4));

// 5) 缺省 limit=2。
active = 0;
peak = 0;
const tasks5 = [makeTracked(0, 25), makeTracked(1, 25), makeTracked(2, 25), makeTracked(3, 25)];
await runPipeline(tasks5);
if (peak !== 2) throw new Error("缺省并发应为 2，实际峰值 " + String(peak));
console.log('async-pipeline ok');
