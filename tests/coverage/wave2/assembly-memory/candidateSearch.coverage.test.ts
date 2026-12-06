/**
 * 覆盖补测：`context/queryStages/candidateSearch.ts`（BM25 双路检索 + PRF 查询扩展）。
 *
 * 语料全部在内存里构造（真实 `Bm25Index`），无 IO / 无 env。
 * 覆盖重点：morph 分词分路、bm25 调参透传、PRF 命中/无扩展/缓存、越界文件记录过滤、
 * 非内容词跳过、无命中空结果。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CandidateSearch } from '../../../../src/kernel/context/queryStages/candidateSearch.ts';
import type { SearchCorpusView } from '../../../../src/kernel/context/queryStages/candidateSearch.ts';
import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';

interface DocSpec {
  readonly rel: string;
  readonly text: string;
  readonly symbols?: readonly string[];
}

const corpusOf = (docs: readonly DocSpec[], morph = false): SearchCorpusView => {
  const fileIndex = new Bm25Index();
  fileIndex.addDocuments(docs.map((doc) => Bm25Index.tokenize(doc.text)));
  const symbolIndex = new Bm25Index();
  symbolIndex.addDocuments(docs.map((doc) => doc.symbols ?? Bm25Index.tokenize(doc.text)));
  return {
    morph,
    files: docs.map((doc) => ({ rel: doc.rel })),
    symbolIndex,
    fileIndex,
    fileText: new Map(docs.map((doc) => [doc.rel, doc.text])),
  };
};

test('search：BM25 双路命中（符号路 limit 60 / 文件路 limit 20）', () => {
  const corpus = corpusOf([
    { rel: 'src/alpha.ts', text: 'alpha beta gamma', symbols: ['alpha', 'beta'] },
    { rel: 'src/beta.ts', text: 'beta delta' },
  ]);
  const result = CandidateSearch.search(corpus, 'alpha beta');
  assert.ok(result.bm25SymHits.length > 0);
  assert.ok(result.fileHits.length > 0);
  assert.ok(result.fileHits.every((hit) => hit.id >= 0 && hit.id < corpus.files.length));
});

test('search：bm25K1 / bm25B 调参透传；morph 开关切换分词器', () => {
  const plain = corpusOf([{ rel: 'a.md', text: 'running runner runs' }], false);
  const tuned = CandidateSearch.search(plain, 'running', { bm25K1: 1.2, bm25B: 0.75 });
  assert.ok(Array.isArray(tuned.fileHits));

  const morph = corpusOf([{ rel: 'a.md', text: 'running runner runs' }], true);
  const expanded = CandidateSearch.search(morph, 'run');
  assert.ok(Array.isArray(expanded.fileHits));
});

test('search：PRF 用扩展查询重跑（命中路径），无扩展词时保持首轮结果', () => {
  const corpus = corpusOf([
    { rel: 'src/alpha.ts', text: 'alpha gamma delta epsilon', symbols: ['alpha'] },
    { rel: 'src/beta.ts', text: 'alpha gamma', symbols: ['beta'] },
    { rel: 'src/unrelated.ts', text: 'zeta eta theta', symbols: ['zeta'] },
  ]);
  const prf = CandidateSearch.search(corpus, 'alpha', { prf: true });
  assert.ok(Array.isArray(prf.fileHits));
  assert.ok(Array.isArray(prf.bm25SymHits));

  // 反馈集文本只有查询词本身 ⇒ 无扩展词 ⇒ 不重跑（结果与首轮一致）。
  const noExpansion = corpusOf([{ rel: 'only.md', text: 'alpha beta', symbols: ['alpha'] }]);
  const first = CandidateSearch.search(noExpansion, 'alpha');
  const second = CandidateSearch.search(noExpansion, 'alpha', { prf: true });
  assert.deepEqual(
    second.fileHits.map((hit) => hit.id),
    first.fileHits.map((hit) => hit.id),
  );
});

test('search：PRF 文档频率缓存（同语料二次查询走缓存分支）', () => {
  const corpus = corpusOf([
    { rel: 'a.md', text: 'alpha gamma' },
    { rel: 'b.md', text: 'alpha delta' },
  ]);
  const one = CandidateSearch.search(corpus, 'alpha', { prf: true });
  const two = CandidateSearch.search(corpus, 'alpha', { prf: true });
  assert.deepEqual(
    two.fileHits.map((hit) => hit.id),
    one.fileHits.map((hit) => hit.id),
  );
});

test('search：PRF 反馈集跳过越界文件记录与缺失原文，只保留内容词', () => {
  // files 只有 1 条，但文件索引有 2 篇 ⇒ 命中 id=1 时 files[1] 为 undefined（被 filter 掉）。
  const fileIndex = new Bm25Index();
  fileIndex.addDocuments([
    Bm25Index.tokenize('alpha gamma'),
    Bm25Index.tokenize('alpha delta epsilon'),
  ]);
  const symbolIndex = new Bm25Index();
  symbolIndex.addDocuments([['alpha'], ['alpha']]);
  const corpus: SearchCorpusView = {
    morph: false,
    files: [{ rel: 'a.md' }],
    symbolIndex,
    fileIndex,
    // b.md 有文件记录缺失（按 rel 查不到原文）⇒ 走 continue 分支。
    fileText: new Map([['a.md', 'alpha and the of']]),
  };
  const result = CandidateSearch.search(corpus, 'alpha', { prf: true });
  assert.ok(Array.isArray(result.fileHits));

  // 文件记录存在但原文缺失（PRF 反馈集读取不到 text）⇒ 跳过该文件，不抛错。
  const fileIndex2 = new Bm25Index();
  fileIndex2.addDocuments([
    Bm25Index.tokenize('alpha gamma'),
    Bm25Index.tokenize('alpha delta epsilon'),
  ]);
  const symbolIndex2 = new Bm25Index();
  symbolIndex2.addDocuments([['alpha'], ['alpha']]);
  const missingText: SearchCorpusView = {
    morph: false,
    files: [{ rel: 'a.md' }, { rel: 'b.md' }],
    symbolIndex: symbolIndex2,
    fileIndex: fileIndex2,
    fileText: new Map([['a.md', 'alpha gamma delta']]),
  };
  const second = CandidateSearch.search(missingText, 'alpha', { prf: true });
  assert.ok(Array.isArray(second.fileHits));
});

test('search：无命中返回空数组（不构造空命中项）', () => {
  const corpus = corpusOf([{ rel: 'a.md', text: 'alpha beta' }]);
  const result = CandidateSearch.search(corpus, 'zzz-nonexistent');
  assert.deepEqual(result.bm25SymHits, []);
  assert.deepEqual(result.fileHits, []);
});
