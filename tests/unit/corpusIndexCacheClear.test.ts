/**
 * `CorpusIndexCache.clear()` 必须同清硬核验基线（2026-12-12 CR5 P2 / R4-p14-4）。
 *
 * 判据：按 root 清与清空全部两条分支都不再保留 `hardVerifyState`（与 sweepIdle/evictIfNeeded
 * 同口径）；否则工作区切换 / 子代理工作树回收会让该表按 root 数单调累积。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';

import { CorpusIndexCache } from '../../src/kernel/context/corpusIndexCache.ts';

const buildRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-clear-hardverify-'));
  const file = join(root, 'src', 'alpha.ts');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'export const ALPHA = "alpha-answer";', 'utf8');
  return root;
};

const wait = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
};

/** 冷建 → TTL 过期复核 ⇒ hardVerify 基线就位。 */
const primeHardVerify = async (cache: CorpusIndexCache, root: string): Promise<void> => {
  assert.ok((await cache.getAsync(root)) !== null);
  await wait(60);
  assert.ok((await cache.getAsync(root)) !== null);
  assert.notEqual(cache.hardVerifySigFor(root), undefined, '前置：硬核验基线已就位');
};

test('清理单个工作区会取消待执行的索引任务，其他工作区和新的请求仍能预热', async () => {
  const first = buildRoot();
  const second = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, watch: false });
  try {
    assert.equal(cache.get(first, 0), null);
    assert.equal(cache.get(second), null);
    cache.clear(first);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cache.stats().entries, 1);
    assert.ok(cache.get(second));
    assert.equal(cache.get(first), null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(cache.get(first));
  } finally {
    cache.dispose();
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test('清理时旧的异步冷建不能写入缓存，也不能占用新请求的构建任务', async () => {
  const root = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, watch: false });
  try {
    const first = cache.getAsync(root);
    const joined = cache.getAsync(root);
    cache.clear(root);
    const next = cache.getAsync(root);
    assert.equal(await first, null);
    assert.equal(await joined, null);
    assert.ok(await next);
    assert.deepEqual(cache.stats(), { hits: 0, misses: 1, entries: 1 });
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('清空全部工作区后，已经让出事件循环的异步复核不得回填', async () => {
  const root = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, watch: false });
  try {
    assert.ok(await cache.getAsync(root));
    const pending = cache.getAsync(root);
    cache.clear();
    assert.equal(await pending, null);
    assert.equal(cache.stats().entries, 0);
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const action of ['clear', 'dispose'] as const) {
  test(`${action}() 后排队的复核不会重新建立索引`, async () => {
    const root = buildRoot();
    const cache = new CorpusIndexCache({ idleMs: 0, watch: false });
    try {
      assert.equal(cache.get(root, 5000), null);
      assert.equal(cache.get(root, 0), null);
      cache[action]();
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(cache.stats(), { hits: 0, misses: 0, entries: 0 });
    } finally {
      cache.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('clear(root)：同清该 root 的 hardVerifyState（其它 root 不受影响）', async () => {
  const first = buildRoot();
  const second = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, ttlMs: 20 });
  try {
    await primeHardVerify(cache, first);
    await primeHardVerify(cache, second);

    cache.clear(first);
    assert.equal(cache.hardVerifySigFor(first), undefined, '被清 root 的硬核验基线必须一起清掉');
    assert.notEqual(cache.hardVerifySigFor(second), undefined, '其它 root 的基线不受影响');
  } finally {
    cache.dispose();
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test('clear()：清空全部条目时 hardVerifyState 全清', async () => {
  const first = buildRoot();
  const second = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, ttlMs: 20 });
  try {
    await primeHardVerify(cache, first);
    await primeHardVerify(cache, second);

    cache.clear();
    assert.equal(cache.hardVerifySigFor(first), undefined);
    assert.equal(cache.hardVerifySigFor(second), undefined);
  } finally {
    cache.dispose();
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});
