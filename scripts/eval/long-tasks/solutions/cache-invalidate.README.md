# cache-invalidate 参考解

修复 src/store.js 的写路径：set(key, value) 与 delete(key) 都在操作 this.data 后调用 this.cache.delete(key)，使「写→读」「读→写→读」「读→删→读」序列全部命中新语义；KeyValueCache（LRU）保持不变。验收器对 store/cache 跨文件一致性运行机械断言。

## 陷阱点

- set 后立即 get 必须命中新值（缓存不失效 = 旧值）。
- delete 后 get 必须 undefined（缓存复活已删键）。
- 已在缓存中的键被写/删后同样必须失效（不是只修「未缓存键」路径）。
- LRU 淘汰后回源重读必须正确；写回不得复活已删键；store 数据量不受缓存容量影响。
