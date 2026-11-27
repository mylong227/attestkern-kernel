// KV 存储（任务：接入 write-ahead journal + recover() 恢复流程，契约见 README）。
// 当前缺陷：直接覆写 data/state.json——半写崩溃丢数据，无 journal、无恢复。
const { join } = require('node:path');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');

class Store {
  constructor(options) {
    const opts = options === undefined ? {} : options;
    this.dir = opts.dir;
    this.state = new Map();
  }

  set(key, value) {
    this.state.set(key, value);
    this.persist();
  }

  delete(key) {
    this.state.delete(key);
    this.persist();
  }

  get(key) {
    return this.state.get(key);
  }

  data() {
    return Object.fromEntries(this.state);
  }

  persist() {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(join(this.dir, 'state.json'), JSON.stringify(this.data()));
  }
}

module.exports = { Store };
