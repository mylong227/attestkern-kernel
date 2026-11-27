// KV 存储（journal 接入版）：写前追加、recover 重放/截断/断档检测、重放期间拒绝写入。
const { Journal } = require('./journal');

class Store {
  constructor(options) {
    const opts = options === undefined ? {} : options;
    this.dir = opts.dir;
    this.journal = new Journal({ dir: this.dir });
    this.state = new Map();
    this.recovered = false;
    this.recovering = false;
  }

  // recover(options?)：重放合法行 + 物理截断 torn + seq 断档检测；幂等。
  recover(options) {
    const opts = options === undefined ? {} : options;
    this.recovering = true;
    try {
      const loaded = this.journal.load();
      this.state = new Map();
      const gaps = [];
      let expected = 0;
      for (const entry of loaded.entries) {
        if (entry.seq > expected + 1) {
          for (let missing = expected + 1; missing < entry.seq; missing += 1) gaps.push(missing);
        }
        expected = Math.max(expected, entry.seq);
        this.applyEntry(entry);
        if (typeof opts.onEntry === 'function') opts.onEntry(entry);
      }
      this.journal.resetTo(loaded.entries);
      this.recovered = true;
      return { replayed: loaded.entries.length, tornTail: loaded.tornTail, gaps };
    } finally {
      this.recovering = false;
    }
  }

  set(key, value) {
    this.assertWritable();
    this.journal.append('set', { key, value });
    this.state.set(key, value);
  }

  delete(key) {
    this.assertWritable();
    this.journal.append('del', { key });
    this.state.delete(key);
  }

  get(key) {
    return this.state.get(key);
  }

  data() {
    return Object.fromEntries(this.state);
  }

  // 写守卫：recover 之前与重放期间的一切写操作都拒绝。
  assertWritable() {
    if (this.recovering) throw new Error('store recovering：重放期间拒绝写入');
    if (!this.recovered) throw new Error('store not recovered：先调用 recover() 再写入');
  }

  applyEntry(entry) {
    if (entry.op === 'set') {
      this.state.set(entry.payload.key, entry.payload.value);
      return;
    }
    if (entry.op === 'del') {
      this.state.delete(entry.payload.key);
      return;
    }
    throw new Error(`未知 journal op：${String(entry.op)}`);
  }
}

module.exports = { Store };
