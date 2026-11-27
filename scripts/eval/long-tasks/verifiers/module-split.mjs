import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
const require2 = createRequire(process.cwd() + "/");
const { throttle } = require2("./src/throttle.js");
const { debounce } = require2("./src/debounce.js");
const { memoize } = require2("./src/memoize.js");
const facade = require2("./src/index.js");

// 1) debounce：trailing 语义——最后一次调用后 wait 才执行一次。
let debCalls = 0;
let debLastArg = null;
const debounced = debounce((arg) => {
  debCalls += 1;
  debLastArg = arg;
}, 150);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
debounced("a");
await sleep(60);
debounced("b");
await sleep(60);
debounced("c"); // 最后一次：只有它应被执行（此刻距调度 0ms，远小于 wait）
if (debCalls !== 0) throw new Error("wait 未到不应执行（trailing），实际执行 " + String(debCalls) + " 次");
await sleep(200);
if (debCalls !== 1) throw new Error("trailing 应只执行一次，实际 " + String(debCalls));
if (debLastArg !== "c") throw new Error("应执行最后一次的参数 c，实际 " + String(debLastArg));

// 2) throttle：leading 立即执行 + 冷却结束时用最后一次参数补执行一次。
let thrCalls = 0;
let thrLastArg = null;
const throttled = throttle((arg) => {
  thrCalls += 1;
  thrLastArg = arg;
}, 150);
throttled("x1"); // t=0：立即执行
throttled("x2"); // 冷却期内：排队
await sleep(40);
throttled("x3"); // 仍在冷却：排队并覆盖 x2
if (thrCalls !== 1) throw new Error("leading 应立即执行一次，实际 " + String(thrCalls));
await sleep(150); // t≈230：trailing 已在 t≈150 触发
if (thrCalls !== 2) throw new Error("trailing 应补执行一次，实际 " + String(thrCalls));
if (thrLastArg !== "x3") throw new Error("trailing 应用最后一次参数 x3，实际 " + String(thrLastArg));
await sleep(180); // t≈410：冷却早已结束
throttled("x4");
if (thrCalls !== 3) throw new Error("冷却结束后应立即执行，实际 " + String(thrCalls));
if (thrLastArg !== "x4") throw new Error("立即执行应用当前参数 x4，实际 " + String(thrLastArg));

// 3) memoize：按首参缓存，键 = JSON.stringify(首参)。
let computeCount = 0;
const compute = (key) => {
  computeCount += 1;
  return { key };
};
const fast = memoize(compute);
const first = fast({ a: 1 });
if (fast({ a: 1 }) !== first) throw new Error("相同内容的首参应命中缓存");
fast({ a: 2 });
if (computeCount !== 2) throw new Error("不同内容的首参不应共享缓存，实际计算 " + String(computeCount) + " 次");
fast(0);
fast("0");
fast(false);
fast(null);
if (computeCount !== 6) throw new Error("0/\"0\"/false/null 应是互不相同的缓存键（JSON.stringify），实际计算 " + String(computeCount) + " 次");
if (fast(false) !== fast(false)) throw new Error("falsy 键第二次应命中缓存");
if (computeCount !== 6) throw new Error("falsy 键命中缓存不应再计算");

// 4) 门面必须 re-export 子模块的同一函数引用（不是复制品）。
if (facade.throttle !== throttle || facade.debounce !== debounce || facade.memoize !== memoize) {
  throw new Error("src/index.js 必须 re-export 三个子模块（同一函数引用）");
}

// 5) 三个模块文件必须存在（expectedFiles 双保险）。
for (const file of ["src/throttle.js", "src/debounce.js", "src/memoize.js"]) {
  if (!existsSync(file)) throw new Error("缺少文件：" + file);
}
console.log('module-split ok');
