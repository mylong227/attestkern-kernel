// 追加式 journal（JSONL）：写前追加、损坏行检测、物理截断与 seq 续写。
const { join } = require('node:path');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');

// 合法行 = JSON 可解析 + 整数 seq≥1 + 字符串 op；否则视为损坏行（丢弃）。
const parseEntry = (line) => {
  if (line === '') return null;
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (!Number.isInteger(parsed.seq) || parsed.seq < 1) return null;
  if (typeof parsed.op !== 'string') return null;
  return parsed;
};

class Journal {
  constructor(options) {
    const opts = options === undefined ? {} : options;
    this.path = join(opts.dir, 'journal.log');
    this.seq = 0; // 当前最大已提交 seq（load/resetTo 后续写）
  }

  // 写前追加：一条 {seq, op, payload}，seq 自增并返回。
  append(op, payload) {
    this.seq += 1;
    writeFileSync(this.path, `${JSON.stringify({ seq: this.seq, op, payload })}\n`, { flag: 'a' });
    return this.seq;
  }

  // 读取分类：entries 为合法行；tornTail 表示存在被丢弃的损坏行。
  load() {
    if (!existsSync(this.path)) return { entries: [], tornTail: false };
    const lines = readFileSync(this.path, 'utf8').split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    const entries = [];
    let tornTail = false;
    for (const line of lines) {
      const entry = parseEntry(line);
      if (entry === null) {
        tornTail = true;
      } else {
        entries.push(entry);
      }
    }
    return { entries, tornTail };
  }

  // 物理截断：文件重写为合法行，torn 字节不再毒化后续追加。
  resetTo(entries) {
    const text = entries.map((entry) => JSON.stringify(entry)).join('\n');
    writeFileSync(this.path, entries.length > 0 ? `${text}\n` : '', { flag: 'w' });
    this.seq = entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
  }
}

module.exports = { Journal };
