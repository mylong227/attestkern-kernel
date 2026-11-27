// Store：写路径（set/delete）必须同步失效读缓存对应键。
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
    this.cache.delete(key); // 写路径失效缓存：写后立即读必须命中新值
  }
  delete(key) {
    this.data.delete(key);
    this.cache.delete(key); // 删除也失效缓存：不许从缓存复活
  }
  has(key) {
    return this.data.has(key);
  }
  size() {
    return this.data.size;
  }
}

module.exports = { Store };
