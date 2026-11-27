// 倒排索引（任务：把 upsert/remove 从全量重建改成增量更新，契约见 README）。
const tokenize = (text) => {
  const matches = String(text).toLowerCase().match(/[a-z0-9]+/g);
  return matches === null ? [] : matches;
};

class SearchIndex {
  constructor(options) {
    const opts = options === undefined ? {} : options;
    this.opLog = Array.isArray(opts.opLog) ? opts.opLog : null;
    this.docs = new Map(); // docId -> tokens 数组
    this.postings = new Map(); // word -> Map(docId -> count)
  }

  // 缺陷：每次变更都全量重建，opLog 计数随文档数线性膨胀。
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

module.exports = { SearchIndex, tokenize };
