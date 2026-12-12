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
