import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { Store } = require2("./src/store.js");

// 1) 写后立即读必须命中新值。
const s1 = new Store(4);
s1.set("k", "v1");
if (s1.get("k") !== "v1") throw new Error("get 应回源 v1");
s1.set("k", "v2");
if (s1.get("k") !== "v2") throw new Error("set 后立即 get 必须命中新值 v2（缓存未失效）");

// 2) delete 也要失效：删后读必须 undefined，不许从缓存复活。
s1.delete("k");
if (s1.get("k") !== undefined) throw new Error("delete 后 get 必须 undefined（缓存复活了旧值）");

// 3) 「先读（已入缓存）→ 写/删」两条路径都覆盖。
const s2 = new Store(4);
s2.set("a", 1);
s2.set("b", 2);
if (s2.get("a") !== 1 || s2.get("b") !== 2) throw new Error("初读应回源");
s2.set("a", 100); // a 已在缓存中：写必须失效
if (s2.get("a") !== 100) throw new Error("已缓存键被写后必须返回新值");
s2.get("b"); // b 已缓存
s2.delete("b");
if (s2.get("b") !== undefined) throw new Error("已缓存键被删后必须返回 undefined");

// 4) LRU 淘汰不影响正确性；写回不复活已删键。
const s3 = new Store(2);
s3.set("x", 1);
s3.set("y", 2);
s3.set("z", 3); // data 有 x,y,z；缓存容量 2
if (s3.get("x") !== 1 || s3.get("y") !== 2 || s3.get("z") !== 3) throw new Error("LRU 淘汰后回源重读必须正确");
if (s3.size() !== 3) throw new Error("store 数据不得被缓存淘汰影响");
s3.delete("x");
s3.set("y", 20);
if (s3.get("x") !== undefined) throw new Error("已删除键不得被写回复活");
if (s3.get("y") !== 20) throw new Error("y 写后必须命中新值");

// 5) 缺失键回源 undefined；falsy 值正确读写。
const s4 = new Store(2);
s4.set("n", 0);
if (s4.get("n") !== 0) throw new Error("falsy 值也应正确回读");
if (s4.get("missing") !== undefined) throw new Error("不存在的键应 undefined");
s4.set("missing", "now");
if (s4.get("missing") !== "now") throw new Error("新键写后应可读（曾缓存 undefined 也必须失效）");
console.log('cache-invalidate ok');
