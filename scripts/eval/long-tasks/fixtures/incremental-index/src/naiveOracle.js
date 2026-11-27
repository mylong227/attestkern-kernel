// 全量重建参照实现（oracle）：语义唯一权威，验收器逐次比对增量实现与它。
// 注意：oracle 刻意独立实现（不与 src/index.js 共享代码），以便交叉验证。
const tokenize = (text) => {
  const matches = String(text).toLowerCase().match(/[a-z0-9]+/g);
  return matches === null ? [] : matches;
};

class NaiveOracle {
  constructor(options) {
    const opts = options === undefined ? {} : options;
    this.opLog = Array.isArray(opts.opLog) ? opts.opLog : null;
    this.docs = new Map(); // docId -> tokens 数组
    this.postings = new Map(); // word -> Map(docId -> count)
  }

  upsert(docId, text) {
    this.docs.set(docId, tokenize(text));
    this.rebuildAll();
  }

  remove(docId) {
    this.docs.delete(docId);
    this.rebuildAll();
  }

  rebuildAll() {
    this.postings = new Map();
    for (const [docId, tokens] of this.docs) {
      const counts = new Map();
      for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
      for (const [word, count] of counts) {
        let posting = this.postings.get(word);
        if (posting === undefined) {
          posting = new Map();
          this.postings.set(word, posting);
        }
        posting.set(docId, count);
        if (this.opLog !== null) this.opLog.push(word);
      }
    }
  }

  query(term) {
    const posting = this.postings.get(term);
    if (posting === undefined) return [];
    const rows = [];
    for (const [docId, count] of posting) rows.push({ docId, count });
    rows.sort((a, b) => (b.count - a.count) || (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0));
    return rows.map((row) => row.docId);
  }
}

module.exports = { NaiveOracle, tokenize };
