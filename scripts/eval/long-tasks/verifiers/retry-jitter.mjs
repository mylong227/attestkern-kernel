import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { retryWithBackoff, mulberry32 } = require2("./src/index.js");

const recordingSleep = () => {
  const delays = [];
  const sleep = async (ms) => {
    delays.push(ms);
  };
  return { delays, sleep };
};

// 1) 同 seed 两次运行：延迟序列逐次相同；次数 = maxAttempts - 1；第 4 次成功。
const runOnce = async (seed) => {
  const rec = recordingSleep();
  let attempts = 0;
  const value = await retryWithBackoff(
    async () => {
      attempts += 1;
      if (attempts < 4) throw new Error("fail-" + String(attempts));
      return "done";
    },
    { maxAttempts: 4, baseDelayMs: 100, seed, sleep: rec.sleep },
  );
  return { value, attempts, delays: rec.delays };
};
const run1 = await runOnce(20260101);
const run2 = await runOnce(20260101);
if (run1.value !== "done" || run1.attempts !== 4) throw new Error("第 4 次尝试应成功");
if (run1.delays.length !== 3) throw new Error("3 次重试应有 3 个延迟，实际 " + JSON.stringify(run1.delays));
if (JSON.stringify(run1.delays) !== JSON.stringify(run2.delays)) {
  throw new Error(
    "同 seed 延迟序列必须逐次相同：" + JSON.stringify(run1.delays) + " vs " + JSON.stringify(run2.delays),
  );
}
// 边界：第 n 次重试延迟 ∈ [base*2^(n-1), base*2^n)。
run1.delays.forEach((delay, i) => {
  const low = 100 * Math.pow(2, i);
  const high = low * 2;
  if (!(delay >= low && delay < high)) {
    throw new Error("延迟应落在 [" + String(low) + "," + String(high) + ")，实际 " + String(delay));
  }
});
// 且确实带抖动（不恒等于裸退避）。
if (run1.delays.every((delay, i) => delay === 100 * Math.pow(2, i))) {
  throw new Error("jitter 不应恒为 0（无抖动）");
}

// 2) 不同 seed 序列不同。
const run3 = await runOnce(7);
if (JSON.stringify(run3.delays) === JSON.stringify(run1.delays)) {
  throw new Error("不同 seed 的延迟序列应不同");
}

// 3) mulberry32 本身确定性 + 值域 [0,1)：同种子的两个生成器序列逐次相同。
const randA = mulberry32(42);
const randB = mulberry32(42);
const seqA = [randA(), randA()];
const seqB = [randB(), randB()];
if (seqA[0] !== seqB[0] || seqA[1] !== seqB[1]) throw new Error("mulberry32 同种子序列必须相同");
if (!(seqA[0] >= 0 && seqA[0] < 1 && seqA[1] >= 0 && seqA[1] < 1)) throw new Error("mulberry32 输出必须在 [0,1)");
if (typeof mulberry32 !== "function") throw new Error("必须导出 mulberry32");

// 4) 用尽后抛最后一次原始错误对象（引用相等，不是 generic 包装）。
const sentinel = new Error("last-real-error");
let caught = null;
try {
  await retryWithBackoff(
    async () => {
      throw sentinel;
    },
    { maxAttempts: 3, baseDelayMs: 10, seed: 1, sleep: async () => {} },
  );
} catch (error) {
  caught = error;
}
if (caught !== sentinel) throw new Error("用尽后必须抛最后一次原始错误对象（引用相等）");

// 5) 首次成功不等待。
const rec5 = recordingSleep();
const v5 = await retryWithBackoff(async () => "ok", {
  maxAttempts: 3,
  baseDelayMs: 100,
  seed: 9,
  sleep: rec5.sleep,
});
if (v5 !== "ok" || rec5.delays.length !== 0) throw new Error("首次成功不应有延迟");
console.log('retry-jitter ok');
