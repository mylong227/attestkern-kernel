// BUG: 写路径（set/delete）没有失效读缓存——set 后 get 命中旧值，delete 后「复活」。
const { KeyValueCache } = require('./cache.js');

class Store {
  constructor(cacheCapacity = 4) {
    this.data = new Map();
    this.cache = new KeyValueCache(cacheCapacity);
  }
  get(key) {
    if (this.cache.has(key)) return this.cache.get(key);
    const value = this.data.has(key) ? this.data.get(key) : undefined;
    this.cache.set(key, value);
    return value;
  }
  set(key, value) {
    this.data.set(key, value);
    // TODO: 必须失效缓存对应键（否则写后立即读命中旧值）
  }
  delete(key) {
    this.data.delete(key);
    // TODO: 必须失效缓存对应键（否则删除后从缓存复活）
  }
  has(key) {
    return this.data.has(key);
  }
  size() {
    return this.data.size;
  }
}

module.exports = { Store };
