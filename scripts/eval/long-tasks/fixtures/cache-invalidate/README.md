# cache-invalidate

Store（src/store.js）带一个读缓存（src/cache.js 的 KeyValueCache，容量受限 LRU）：

- `get(key)`：缓存命中直接返回；未命中回源 `this.data` 并写入缓存。
- `set(key, value)`：写 `this.data`，同时**必须失效**缓存里的对应键——写后立即 get 必须拿到新值。
- `delete(key)`：删 `this.data`，同时**必须失效**缓存里的对应键——删除后 get 必须 undefined，不许从缓存「复活」。
- 缓存是 LRU：容量满后淘汰最久未使用的键；被淘汰的键之后回源重读是正常行为，不影响正确性。

当前 src/store.js 的写路径没有失效缓存（两个 TODO）——请修复；不许改 src/cache.js 的语义。跨文件状态（store 写路径 ↔ cache 内容）的一致性就是本任务的核心。
