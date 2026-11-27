// 倒排索引（增量版）：upsert/remove 只重算受影响词，查询结果与全量重建 oracle 完全一致。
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

  upsert(docId, text) {
    const oldTokens = this.docs.get(docId);
    const nextTokens = tokenize(text);
    this.docs.set(docId, nextTokens);
    if (oldTokens !== undefined) this.dropDoc(docId, oldTokens);
    this.addDoc(docId, nextTokens);
  }

  remove(docId) {
    const oldTokens = this.docs.get(docId);
    if (oldTokens === undefined) return;
    this.docs.delete(docId);
    this.dropDoc(docId, oldTokens);
  }

  // 清除一个文档对索引的全部词贡献（distinct 词各清一条）。
  dropDoc(docId, tokens) {
    for (const word of new Set(tokens)) {
      const posting = this.postings.get(word);
      if (posting === undefined) continue;
      posting.delete(docId);
      if (posting.size === 0) this.postings.delete(word);
      if (this.opLog !== null) this.opLog.push(word);
    }
  }

  // 写入一个文档的全部词贡献（distinct 词各写一条，带出现次数）。
  addDoc(docId, tokens) {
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
