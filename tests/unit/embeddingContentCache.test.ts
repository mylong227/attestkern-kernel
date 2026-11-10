/**
 * 嵌入内容缓存的内存边界（2026-11-10 内存审计回归）。
 *
 *  - 查询向量也在同一张表里（每个回合的 query 文本都不同），旧实现只有代际清扫 ⇒
 *    只读会话（永不重建）时条目随回合数单调增长；
 *  - 构建失败时旧实现不执行 `endGeneration`，失败代际写入的向量无人回收。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { EmbeddingContentCache } from '../../src/kernel/context/embeddingContentCache.ts';

/** 造一个可区分的向量。 */
const vec = (value: number): number[] => [value, value + 1, value + 2];

test('条目上限：超出后按 LRU 淘汰最旧，查询向量不再无界累积', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 3 });
  for (let i = 0; i < 10; i += 1) {
    cache.store(`query-${String(i)}`, 'query', vec(i));
  }
  assert.equal(cache.stats().entries, 3);
  assert.equal(cache.lookup('query-0', 'query', 3), undefined, '最旧查询向量应被淘汰');
  assert.deepEqual(cache.lookup('query-9', 'query', 3), vec(9), '最新查询仍命中');
});

test('角色参与键：同一文本的 query / document 向量互不覆盖', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 10 });
  cache.store('same text', 'query', vec(1));
  cache.store('same text', 'document', vec(9));
  assert.deepEqual(cache.lookup('same text', 'query', 3), vec(1));
  assert.deepEqual(cache.lookup('same text', 'document', 3), vec(9));
});

test('失败代际显式放弃：abortGeneration 只丢本代条目，保留上一代可用向量', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 10 });
  cache.store('stable', 'document', vec(1));
  cache.beginGeneration();
  cache.store('half-written', 'document', vec(2));
  cache.abortGeneration();
  assert.deepEqual(cache.lookup('stable', 'document', 3), vec(1), '上一代向量必须保留');
  assert.equal(
    cache.lookup('half-written', 'document', 3),
    undefined,
    '失败代写入的半批向量必须被回收',
  );
});

test('成功代际清扫：只保留本次构建碰过的向量', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 10 });
  cache.store('old', 'document', vec(1));
  cache.beginGeneration();
  cache.store('new', 'document', vec(2));
  cache.endGeneration();
  assert.equal(cache.lookup('old', 'document', 3), undefined, '未复用向量应被清扫');
  assert.deepEqual(cache.lookup('new', 'document', 3), vec(2));
});
