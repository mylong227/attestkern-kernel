/**
 * 确定性压缩器缓存预算判据（2026-11-08 审计 P2）：
 * 旧实现只按条数封顶（1024 × 256K ≈ 0.5 GB）；现必须同时受总字符预算约束。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { CompressionTextCache } from '../../src/kernel/context/compaction/deterministicCompressor/compressionTextCache.ts';
import { DeterministicCompressor } from '../../src/kernel/context/compaction/deterministicCompressor.ts';

describe('DeterministicCompressor 缓存预算（2026-11-08 审计 P2）', () => {
  test('大量 64K 文本不会把收缩缓存撑过总字符预算', () => {
    const compressor = new DeterministicCompressor();
    for (let index = 0; index < 64; index += 1) {
      // 每条 64K，64 条 = 4 MiB 文本；旧实现会全部保留（4 MiB > 1 Mi 预算）。
      compressor.shrinkLossless(`#${String(index)}:${'x'.repeat(64 * 1024)}`);
    }
    const { entries, keyChars: retainedChars } = compressor.cacheStats().shrink;
    assert.equal(entries, 15);
    assert.equal(retainedChars, 15 * (64 * 1024 + 4));
    assert.ok(
      retainedChars <= CompressionTextCache.MAX_TOTAL_CHARS,
      `缓存保留 ${String(retainedChars)} 字符，超过预算 ${String(CompressionTextCache.MAX_TOTAL_CHARS)}`,
    );
    assert.ok(entries < 64, '预算生效时必须淘汰旧条目');
  });

  test('字节缓存同样受总字符预算约束', () => {
    const compressor = new DeterministicCompressor();
    for (let index = 0; index < 64; index += 1) {
      compressor.byteLength(`#${String(index)}:${'y'.repeat(64 * 1024)}`);
    }
    const stats = compressor.cacheStats();
    assert.equal(stats.bytes.entries, 15);
    assert.equal(stats.bytes.keyChars, 15 * (64 * 1024 + 4));
    assert.ok(stats.bytes.keyChars <= CompressionTextCache.MAX_TOTAL_CHARS);
    assert.deepEqual(stats.shrink, { entries: 0, keyChars: 0 });
    assert.deepEqual(new DeterministicCompressor().cacheStats().bytes, { entries: 0, keyChars: 0 });
  });

  test('命中刷新淘汰顺序，重复读取不重复计量，超长条目不挤占缓存', () => {
    let computations = 0;
    const cache = new CompressionTextCache(text => {
      computations += 1;
      return text.length;
    });
    const size = 256 * 1024;
    const a = 'a'.repeat(size);
    const b = 'b'.repeat(size);
    const e = 'e'.repeat(size);
    for (const key of [a, b, 'c'.repeat(size), 'd'.repeat(size)]) assert.equal(cache.get(key), size);
    const full = cache.stats();
    assert.deepEqual(full, { entries: 4, keyChars: 1024 * 1024 });
    assert.equal(cache.get(a), size);
    assert.equal(cache.get(e), size);
    assert.equal(cache.get(a), size);
    assert.equal(computations, 5);
    assert.equal(cache.get(b), size);
    assert.equal(computations, 6);
    assert.equal(cache.get(a + '+'), size + 1);
    assert.equal(cache.get(a + '+'), size + 1);
    assert.equal(computations, 8);
    assert.deepEqual(cache.stats(), full);
    assert.ok(Object.isFrozen(full));
  });

  test('条数上限和单次多条淘汰都适用于零值', () => {
    const cache = new CompressionTextCache(() => 0);
    for (let i = 0; i < 1025; i += 1) assert.equal(cache.get(String(i).padStart(4, '0')), 0);
    assert.deepEqual(cache.stats(), { entries: 1024, keyChars: 4096 });
    for (const key of ['a', 'b', 'c', 'd']) cache.get(key.repeat(256 * 1024));
    assert.deepEqual(cache.stats(), { entries: 4, keyChars: 1024 * 1024 });
  });
});
