# lru-cache 参考解

实现 LRU 缓存类 LRUCache(capacity)：get(key)（命中则提升为最近使用并返回值，否则 undefined）、put(key, value)（写入并提升；超容量时淘汰最久未使用项）、size()。当前构造函数直接抛错，请实现。

参考解为 src/index.js 的完整实现；验收器对其运行机械断言。
