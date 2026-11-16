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

test('成功代际清扫：保留窗 = 本代 + 上一构建，未被再碰的两次构建后回收', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 10 });
  cache.store('old', 'document', vec(1));
  cache.beginGeneration();
  cache.store('new', 'document', vec(2));
  cache.endGeneration();
  // 用条目数断言（lookup 会刷新代际，不能在这里探测 'old'）。
  assert.equal(cache.stats().entries, 2, '上一构建的向量保留一代（old+new 都在）');
  // 第二次构建不碰 'old' ⇒ 两次构建后回收。
  cache.beginGeneration();
  cache.store('newest', 'document', vec(3));
  cache.endGeneration();
  assert.equal(cache.stats().entries, 2, 'old 被清扫（new+newest 保留）');
  assert.equal(cache.lookup('old', 'document', 3), undefined, '两次构建未碰的向量应被清扫');
  assert.deepEqual(cache.lookup('new', 'document', 3), vec(2), '上次构建碰过的向量仍在保留窗内');
});

test('跨 root 交替构建互不误扫（M89 保留窗）：A/B 交替各保留自己的向量', () => {
  const cache = new EmbeddingContentCache({ maxEntries: 10 });
  // root A 构建。
  cache.beginGeneration();
  cache.store('doc-a', 'document', vec(1));
  cache.endGeneration();
  // root B 构建（旧语义会把 doc-a 扫掉 ⇒ B/A 交替时整仓重嵌入）。
  cache.beginGeneration();
  cache.store('doc-b', 'document', vec(2));
  cache.endGeneration();
  assert.deepEqual(cache.lookup('doc-a', 'document', 3), vec(1), 'A 的向量必须撑过 B 的构建');
  assert.deepEqual(cache.lookup('doc-b', 'document', 3), vec(2));
  // root A 再构建（重触 doc-a + 新增 doc-a2，不碰 doc-b）。
  cache.beginGeneration();
  cache.store('doc-a', 'document', vec(1));
  cache.store('doc-a2', 'document', vec(3));
  cache.endGeneration();
  assert.deepEqual(cache.lookup('doc-b', 'document', 3), vec(2), 'B 的向量必须撑过 A 的下一次构建');
  assert.deepEqual(cache.lookup('doc-a', 'document', 3), vec(1), 'A 刚碰过的向量保留');
  // root B 再构建（重触 doc-b，不碰 A 的向量）⇒ A 的向量仍保留。
  cache.beginGeneration();
  cache.store('doc-b', 'document', vec(2));
  cache.endGeneration();
  assert.deepEqual(cache.lookup('doc-a', 'document', 3), vec(1), 'A 的向量必须撑过 B 的下一次构建');
  assert.deepEqual(cache.lookup('doc-a2', 'document', 3), vec(3), 'A 上一构建的新向量仍在保留窗');
});
