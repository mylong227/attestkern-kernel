import assert from 'node:assert/strict';
import { test } from 'vitest';
import { repoMapCacheSlice } from '../../../src/kernel/config/slices/repoMapCacheSlice.ts';

test('语料缓存配置仅接受非负有限毫秒数，拒绝未知键', () => {
  assert.deepEqual(repoMapCacheSlice.parse({}), { repoMapTtlMs: 30_000 });
  for (const repoMapTtlMs of [0, 1.5, 60_000]) {
    assert.deepEqual(repoMapCacheSlice.parse({ repoMapTtlMs }), { repoMapTtlMs });
  }
  for (const repoMapTtlMs of [-1, NaN, Infinity, '100', null, false]) {
    assert.equal(repoMapCacheSlice.tryParse({ repoMapTtlMs }), undefined);
  }
  assert.equal(repoMapCacheSlice.tryParse({ ttlMs: 100 }), undefined);
});

test('嵌入批量只接受正整数，不改变索引 TTL', () => {
  assert.deepEqual(repoMapCacheSlice.parse({ embedBatch: 3 }), { repoMapTtlMs: 30_000, embedBatch: 3 });
  for (const embedBatch of [0, -1, 1.5, NaN, Infinity, '3']) {
    assert.equal(repoMapCacheSlice.tryParse({ embedBatch }), undefined);
  }
});
