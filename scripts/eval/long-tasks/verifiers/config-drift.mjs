import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require2 = createRequire(process.cwd() + "/");
const { deepMerge } = require2("./src/index.js");

// 1) config/base.json + config/override.json 的真实合并（falsy 覆盖 + 数组替换）。
const base = JSON.parse(readFileSync("config/base.json", "utf8"));
const override = JSON.parse(readFileSync("config/override.json", "utf8"));
const merged = deepMerge(base, override);
if (merged.server.host !== "0.0.0.0") throw new Error("未漂移的键应保留");
if (merged.server.port !== 0) throw new Error("显式 0 必须覆盖 8080（真值判断会丢）");
if (merged.server.debug !== false) throw new Error("显式 false 必须覆盖 true");
if (JSON.stringify(merged.features) !== JSON.stringify(["gamma"])) throw new Error("数组应整体替换");
if (merged.retries !== 3) throw new Error("override 缺席的键应保留");
if (merged.label !== "") throw new Error("显式空串必须覆盖 base");
if (JSON.stringify(merged.proxy) !== JSON.stringify({ host: "10.0.0.1" })) throw new Error("null → 对象应整体替换");
if (merged.owner.name !== "team" || JSON.stringify(merged.owner.tags) !== "[]") throw new Error("递归合并 + 空数组替换不符");
if (JSON.stringify(merged.extra) !== JSON.stringify({ note: null })) throw new Error("新增键应写入");

// 2) 显式 falsy 值逐一覆盖。
const falsy = deepMerge({ a: 1, b: true, c: "x", d: 5, e: {} }, { a: null, b: false, c: "", d: 0, e: [] });
if (falsy.a !== null || falsy.b !== false || falsy.c !== "" || falsy.d !== 0) {
  throw new Error("null/false/\"\"/0 必须覆盖 base");
}
if (JSON.stringify(falsy.e) !== "[]") throw new Error("空数组应整体替换 base 对象");

// 3) undefined 跳过（保留 base 值）。
const skipped = deepMerge({ a: 1, b: 2 }, { a: undefined });
if (skipped.a !== 1 || skipped.b !== 2) throw new Error("undefined 应跳过并保留 base 值");
if (!("a" in skipped)) throw new Error("undefined 跳过应保留键本身");

// 4) 数组整体替换、嵌套对象内的数组也是整体替换。
const arrReplaced = deepMerge({ list: [{ x: 1 }], m: { n: [1, 2] } }, { list: [{ y: 2 }], m: { n: [9] } });
if (JSON.stringify(arrReplaced.list) !== JSON.stringify([{ y: 2 }])) throw new Error("数组元素不得与 base 递归合并");
if (JSON.stringify(arrReplaced.m.n) !== JSON.stringify([9])) throw new Error("嵌套数组应整体替换");

// 5) 深嵌套 + 新键 + 不改入参 + 返回新对象。
const baseDeep = { a: { b: { c: 1, d: 2 } }, keep: { x: 1 } };
const snapshot = JSON.stringify(baseDeep);
const out = deepMerge(baseDeep, { a: { b: { c: 99 } }, added: "n" });
if (out.a.b.c !== 99 || out.a.b.d !== 2) throw new Error("深嵌套递归合并不符");
if (out.added !== "n" || out.keep.x !== 1) throw new Error("新增/保留键不符");
if (JSON.stringify(baseDeep) !== snapshot) throw new Error("不得修改入参");
if (out === baseDeep || out.a === baseDeep.a) throw new Error("必须返回新对象（含子树）");

// 6) 标量与对象互替换。
if (deepMerge({ a: { x: 1 } }, { a: 5 }).a !== 5) throw new Error("标量应整体替换对象");
if (JSON.stringify(deepMerge({ a: 5 }, { a: { x: 1 } }).a) !== JSON.stringify({ x: 1 })) throw new Error("对象应整体替换标量");
console.log('config-drift ok');
