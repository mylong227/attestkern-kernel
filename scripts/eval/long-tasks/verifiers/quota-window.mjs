import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { createRateLimiter } = require2("./src/index.js");

// 1) 时间戳序列重放：limit=3，windowMs=60000（事件开区间 (ts-60000, ts]，过期条件 event <= ts-60000）。
const limiter = createRateLimiter(3, 60000);
const replay = [
  [0, true], // 已允许 [0]
  [1000, true], // [0,1000]
  [2000, true], // [0,1000,2000] 窗口打满
  [3000, false], // 3 个已允许 → 拒（拒绝不记录）
  [61000, true], // 0、1000 过期（边界：1000 <= 61000-60000）→ 剩 1 → 放行
  [61500, true], // 剩 2 → 放行 → [2000,61000,61500]
  [62000, true], // 边界陷阱：t=2000 恰好 60000 龄 → 已过期 → 剩 2 → 放行（写成 >= 会判拒）
  [62500, false], // [61000,61500,62000] 打满 → 拒
  [121500, true], // 61000、61500 过期（61500 <= 121500-60000）→ 剩 1 → 放行
  [121600, true], // 剩 2 → 放行
  [121700, false], // 打满 → 拒（固定窗口分桶在这是新桶，会错放）
];
for (const [ts, expected] of replay) {
  const got = limiter.allow(ts);
  if (got !== expected) {
    throw new Error("t=" + String(ts) + " 应为 " + String(expected) + "，实际 " + String(got));
  }
}

// 2) 突刺后回落 + 拒绝不消耗配额：limit=2，windowMs=10000。
const burst = createRateLimiter(2, 10000);
const burstReplay = [
  [0, true],
  [1, true], // 打满
  [2, false],
  [3, false], // 连续拒：不得把拒绝也记进去
  [10001, true], // 0、1 都过期（1 <= 10001-10000）→ 清空
  [10002, true],
  [10003, false], // 重新打满
  [20002, true], // 10001、10002 过期（10002 <= 20002-10000）→ 清空
  [20003, true],
  [20004, false], // 打满 → 拒
];
for (const [ts, expected] of burstReplay) {
  const got = burst.allow(ts);
  if (got !== expected) {
    throw new Error("burst t=" + String(ts) + " 应为 " + String(expected) + "，实际 " + String(got));
  }
}

// 3) 接口形状 + limit=1 的基本放行/拒绝。
const shape = createRateLimiter(1, 1000);
if (typeof shape.allow !== "function") throw new Error("createRateLimiter 应返回 { allow(ts) }");
if (shape.allow(0) !== true || shape.allow(1) !== false || shape.allow(1000) !== true) {
  throw new Error("limit=1 基本语义不符（t=1000 恰好 1000 龄应过期放行）");
}
console.log('quota-window ok');
