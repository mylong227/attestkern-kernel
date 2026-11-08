/**
 * 确定性压缩器缓存预算判据（2026-11-08 审计 P2）：
 * 旧实现只按条数封顶（1024 × 256K ≈ 0.5 GB）；现必须同时受总字符预算约束。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { DeterministicCompressor } from '../../src/kernel/context/deterministicCompressor.ts';

describe('DeterministicCompressor 缓存预算（2026-11-08 审计 P2）', () => {
  test('大量 64K 文本不会把收缩缓存撑过总字符预算', () => {
    const compressor = new DeterministicCompressor();
    for (let index = 0; index < 64; index += 1) {
      // 每条 64K，64 条 = 4 MiB 文本；旧实现会全部保留（4 MiB > 1 Mi 预算）。
      compressor.shrinkLossless(`#${String(index)}:${'x'.repeat(64 * 1024)}`);
    }
    const internals = compressor as unknown as { shrinkCache: Map<string, string> };
    let retainedChars = 0;
    for (const key of internals.shrinkCache.keys()) retainedChars += key.length;
    assert.ok(
      retainedChars <= DeterministicCompressor.CACHE_TOTAL_TEXT_CHARS,
      `缓存保留 ${String(retainedChars)} 字符，超过预算 ${String(DeterministicCompressor.CACHE_TOTAL_TEXT_CHARS)}`,
    );
    assert.ok(internals.shrinkCache.size < 64, '预算生效时必须淘汰旧条目');
  });

  test('字节缓存同样受总字符预算约束', () => {
    const compressor = new DeterministicCompressor();
    for (let index = 0; index < 64; index += 1) {
      compressor.byteLength(`#${String(index)}:${'y'.repeat(64 * 1024)}`);
    }
    const internals = compressor as unknown as { byteChars: number };
    assert.ok(internals.byteChars <= DeterministicCompressor.CACHE_TOTAL_TEXT_CHARS);
  });
});
