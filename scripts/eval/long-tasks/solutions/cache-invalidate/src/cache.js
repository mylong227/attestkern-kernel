// 容量受限的读缓存（LRU）：get 命中提升，set 写入并提升，超容量淘汰最久未用。
class KeyValueCache {
  constructor(capacity) {
    const cap = Number.isInteger(capacity) && capacity >= 1 ? capacity : 1;
    this.capacity = cap;
    this.map = new Map();
  }
  get(key) {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }
  delete(key) {
    this.map.delete(key);
  }
  has(key) {
    return this.map.has(key);
  }
  size() {
    return this.map.size;
  }
}

module.exports = { KeyValueCache };
