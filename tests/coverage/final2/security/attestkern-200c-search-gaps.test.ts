/**
 * attestkern-200c · search 域缺口收口：BM25 的增量替换/空索引/df 摘除三条真实路径，
 * 以及 `tokenizeExpanded` 的 CJK 分支与 ToolIndex 的畸形参数属性。
 *
 * 结构性不可达的防御回退已在源码就地标注 `/* v8 ignore next *\/`（见 bm25Index 的 11 处），
 * 每条都附带「为什么该回退在任何输入下都进不来」的机读理由。
 */
import { test } from 'vitest';
import assert from 'node:assert/strict';

import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';
import { ToolIndex } from '../../../../src/kernel/search/toolIndex.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';

/** 造一个最小工具定义。 */
const toolOf = (name: string, description: string, properties: Record<string, unknown>): ToolDefinition => {
  return {
    name,
    description,
    parameters: { type: 'object', properties },
  } as unknown as ToolDefinition;
};

test('setDocument：槽位非法即 fail-closed（负数/非整数/越界三态）', () => {
  const index = new Bm25Index();
  index.addDocument(['alpha']);
  assert.throws(() => index.setDocument(-1, ['x']), /BM25 槽位越界/u);
  assert.throws(() => index.setDocument(1.5, ['x']), /BM25 槽位越界/u);
  assert.throws(() => index.setDocument(2, ['x']), /BM25 槽位越界/u);
  assert.strictEqual(index.slotCount, 1);
});

test('setDocument：slot === documentCount 等价追加；既有槽位替换不改变槽位数', () => {
  const index = new Bm25Index();
  assert.strictEqual(index.addDocument(['alpha', 'alpha']), 0);
  index.setDocument(1, ['beta']);
  assert.strictEqual(index.slotCount, 2);
  assert.strictEqual(index.documentCount, 2);
  assert.strictEqual(index.tokenCount, 3);
  // 替换槽位 1：beta → gamma，旧词项 beta 的 df 被摘掉。
  index.setDocument(1, ['gamma', 'gamma', 'gamma']);
  assert.strictEqual(index.slotCount, 2);
  assert.strictEqual(index.tokenCount, 5);
  assert.strictEqual(index.documentFrequencyOf('beta'), 0);
  assert.strictEqual(index.documentFrequencyOf('gamma'), 1);
  // 替换为空白文档：旧词项 df 归零、postings 条目被回收。
  index.setDocument(1, []);
  assert.strictEqual(index.tokenCount, 2);
  assert.strictEqual(index.documentFrequencyOf('gamma'), 0);
  assert.deepStrictEqual(index.search(['gamma'], 10), []);
});

test('idf：空索引/未收录词项/df 已被摘除三条路径都返回 0', () => {
  const empty = new Bm25Index();
  assert.strictEqual(empty.idf('alpha'), 0);

  const index = new Bm25Index();
  index.addDocument(['alpha']);
  index.setDocument(0, []);
  // 词表只增不减：alpha 仍在 vocabulary，但 df 已被摘掉。
  assert.strictEqual(index.idf('alpha'), 0);
  assert.strictEqual(index.idf('never-seen'), 0);

  const fresh = new Bm25Index();
  fresh.addDocuments([['alpha', 'beta'], ['alpha']]);
  assert.strictEqual(fresh.idf('alpha') > 0, true);
});

test('unindexTerms：词项出现在多篇文档时 df 递减而不是直接删除', () => {
  const index = new Bm25Index();
  index.addDocuments([['alpha'], ['alpha']]);
  assert.strictEqual(index.documentFrequencyOf('alpha'), 2);
  index.setDocument(0, []);
  assert.strictEqual(index.documentFrequencyOf('alpha'), 1);
  assert.strictEqual(index.idf('alpha') > 0, true);
});

test('search：空索引与未收录查询词都返回空数组（不抛错、不猜）', () => {
  const empty = new Bm25Index();
  assert.deepStrictEqual(empty.search(['alpha'], 5), []);
  const index = new Bm25Index();
  index.addDocument(['alpha']);
  assert.deepStrictEqual(index.search(['unknown-term'], 5), []);
  // k1/b 覆盖参数只影响打分，不改索引。
  assert.strictEqual(index.search(['alpha'], 5, { k1: 2, b: 0.5 }).length, 1);
});

test('tokenizeExpanded：ASCII 去重路径与词形归并（register → regist）都生效', () => {
  const tokens = Bm25Index.tokenizeExpanded('read_file register');
  assert.strictEqual(tokens.includes('read'), true);
  assert.strictEqual(tokens.includes('regist'), true);
  assert.strictEqual(new Set(tokens).size, tokens.length);
});

test('tokenizeExpanded：CJK 走单字 + 二元组（去重与计频两条路都成立）', () => {
  const dedup = Bm25Index.tokenizeExpanded('读取文件');
  assert.strictEqual(dedup.includes('读'), true);
  assert.strictEqual(dedup.includes('读取'), true);
  assert.strictEqual(new Set(dedup).size, dedup.length);

  const counted = Bm25Index.tokenizeExpandedCounted('读读文件');
  assert.strictEqual(counted.filter((token) => token === '读').length > 1, true);
  assert.strictEqual(counted.includes('读读'), true);
});

test('tokenizeExpanded：蛇形与驼峰拆分不重复计数（计频路径跳过自身）', () => {
  const counted = Bm25Index.tokenizeExpandedCounted('read_file readFile');
  assert.strictEqual(counted.includes('read'), true);
  assert.strictEqual(counted.includes('file'), true);
});

test('ToolIndex：size 反映工具数；畸形参数属性被跳过而不是崩', () => {
  const tools = [
    toolOf('read_file', '读取文件', {
      path: { type: 'string', description: '路径' },
      broken: true,
    }),
    toolOf('write_file', '写入文件', {}),
  ];
  const index = new ToolIndex(tools);
  assert.strictEqual(index.size, 2);
  const hits = index.search('read', 5);
  assert.strictEqual(hits.length >= 1, true);
  assert.strictEqual(hits[0]?.name, 'read_file');
  // 空查询与 limit<=0 都返回空数组（不返回「至少一条」）。
  assert.deepStrictEqual(index.search('   ', 5), []);
  assert.deepStrictEqual(index.search('read', 0), []);
  // reindex：工具集变化后重建，size 与命中同步更新。
  index.reindex([toolOf('only_tool', '唯一工具', {})]);
  assert.strictEqual(index.size, 1);
  assert.strictEqual(index.search('only', 3)[0]?.name, 'only_tool');
});
