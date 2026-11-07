import { createRequire } from 'node:module';
const require2 = createRequire(process.cwd() + "/");
const { LRUCache } = require2("./src/index.js");
const cache = new LRUCache(2);
cache.put("a", 1);
cache.put("b", 2);
if (cache.get("a") !== 1) throw new Error("a 应命中");
cache.put("c", 3); // 淘汰 b（a 刚被提升）
if (cache.get("b") !== undefined) throw new Error("b 应被淘汰");
if (cache.get("a") !== 1 || cache.get("c") !== 3) throw new Error("a/c 应在");
if (cache.size() !== 2) throw new Error("size 应为 2");
console.log('lru-cache ok');
