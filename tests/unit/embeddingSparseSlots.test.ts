/**
 * 嵌入缓存适配器：内层短返回时槽位必须补零向量（security/cov-v F1）。
 *
 * `new Array(n)` + `.map()` 会跳过空洞：内层少返回向量时会把空洞原样交给调用方
 * （JSON 序列化成 `null`），与「与输入等长、失败槽位补零」的契约相反。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DiskCachedEmbeddingAdapter } from '../../src/kernel/adapters/embedding/diskCachedEmbeddingAdapter.ts';
import type { EmbeddingPort } from '../../src/contracts/ports/model/embedding/embeddingPort.ts';

const innerOf = (returned: number): EmbeddingPort => ({
  dim: 3,
  embed: async () => Array.from({ length: returned }, () => [1, 2, 3]),
});

test('embed：内层少返回向量时，缺失槽位补零且数组无空洞', async () => {
  const adapter = new DiskCachedEmbeddingAdapter({ inner: innerOf(1), cacheDir: '' });
  const vectors = await adapter.embed(['a', 'b', 'c']);
  assert.equal(vectors.length, 3);
  for (let index = 0; index < vectors.length; index += 1) {
    assert.equal(index in vectors, true, `槽位 ${String(index)} 不得是空洞`);
    assert.equal(vectors[index]?.length, 3);
  }
  assert.deepEqual(vectors[1], [0, 0, 0]);
  assert.deepEqual(vectors[2], [0, 0, 0]);
});

test('embed：内层返回空数组时全部槽位补零', async () => {
  const adapter = new DiskCachedEmbeddingAdapter({ inner: innerOf(0), cacheDir: '' });
  const vectors = await adapter.embed(['a', 'b']);
  assert.deepEqual(vectors, [[0, 0, 0], [0, 0, 0]]);
});
