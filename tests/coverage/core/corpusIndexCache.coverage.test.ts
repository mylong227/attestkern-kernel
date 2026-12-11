/**
 * 覆盖率补测（域 D / context）：`CorpusIndexCache`。
 *
 * 覆盖目标：
 *  - TTL 命中 / 冷启动 getAsync 单飞 / 同步 get 后台预热与调度去重；
 *  - stat 快路径（非空 statSig 对账、空哨兵 + 10×TTL 硬核验、签名失配回落）；
 *  - 路径级增量复用（touch 未变 ⇒ 复用、内容真变 ⇒ 增量重建、文件集合变 ⇒ 全量重建、
 *    删除路径、变更条数超上限的哨兵收敛）；
 *  - 空闲淘汰、条数/字节预算驱逐、onEvict/onSample 回调、clear/invalidate 两种失效语义、
 *    stats/bytesInUse/statSigFor/hardVerifySigFor/dispose。
 *
 * 变更路径通过 `watch.markChanged`（生产 watcher 回调与测试共用入口）注入，避免依赖
 * 文件系统事件时序造成抖动。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, test } from 'vitest';

import { CorpusIndexCache } from '../../../src/kernel/context/corpusIndexCache.ts';

/** 建一个稳定小语料（两条文件）。 */
const buildRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-d-'));
  const files: Readonly<Record<string, string>> = {
    'src/alpha.ts': 'export class Alpha { public run(): number { return 1; } }\n',
    'src/beta.ts': 'export const BETA = 2;\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  return root;
};

/** 临时根集合：统一 best-effort 清理。 */
const roots: string[] = [];
const newRoot = (): string => {
  const root = buildRoot();
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Windows 句柄占用时忽略。
    }
  }
});

test('默认 TTL：冷启动 getAsync、TTL 命中 get/getAsync、命中率与观测读数', async () => {
  const root = newRoot();
  const samples: boolean[] = [];
  const cache = new CorpusIndexCache({ watch: true, idleMs: 0, onSample: (hit) => samples.push(hit) });
  try {
    const cold = await cache.getAsync(root);
    assert.ok(cold !== null);
    assert.equal(cold.files.length, 2);
    assert.ok(cold.files.some((file) => file.rel.endsWith('alpha.ts')));
    assert.deepEqual(samples, [false]);

    // TTL 内同步 get 直接命中（不重建、刷新 lastAccess）。
    const hit = cache.get(root);
    assert.equal(hit, cold);
    // TTL 内 getAsync 也命中。
    assert.equal(await cache.getAsync(root), cold);
    const stats = cache.stats();
    assert.equal(stats.misses, 1);
    assert.ok(stats.hits >= 2);
    assert.equal(stats.entries, 1);
    assert.ok(cache.bytesInUse() > 0);
    assert.equal(typeof cache.statSigFor(root), 'string');
  } finally {
    cache.dispose();
  }
});

test('冷启动单飞：并发 getAsync 共用一次构建', async () => {
  const root = newRoot();
  const cache = new CorpusIndexCache({ watch: false, idleMs: 0 });
  try {
    const [first, second] = await Promise.all([cache.getAsync(root), cache.getAsync(root)]);
    assert.ok(first !== null);
    assert.equal(second, first);
    assert.equal(cache.stats().misses, 1);
    assert.equal(cache.stats().entries, 1);
  } finally {
    cache.dispose();
  }
});

test('ttl=0 复验链：stat 复用 → 空哨兵硬核验 → 路径复用 → 增量重建 → 全量重建 → 删除路径', async () => {
  const root = newRoot();
  const cache = new CorpusIndexCache({ watch: true, idleMs: 0, ttlMs: 0 });
  try {
    const cold = await cache.getAsync(root);
    assert.ok(cold !== null);

    // 非空 statSig 对账通过 ⇒ stat 复用（并写空哨兵）。
    const statReused = await cache.getAsync(root);
    assert.equal(statReused?.files.length, 2);
    assert.equal(cache.statSigFor(root), '');
    assert.equal(typeof cache.hardVerifySigFor(root), 'string');

    // 空哨兵 + 硬核验到期且签名一致 ⇒ 再复用。
    assert.equal(await cache.getAsync(root), statReused);

    // 只 touch/标记变更但内容未变 ⇒ 路径级复用（不重建）。
    cache.watch.markChanged(root, 'src/alpha.ts');
    const pathReused = await cache.getAsync(root);
    assert.equal(pathReused?.files.length, 2);

    // 内容真变 ⇒ 路径级增量重建。
    writeFileSync(join(root, 'src/alpha.ts'), 'export class Alpha { public run(): string { return "v2"; } }\n', 'utf8');
    cache.watch.markChanged(root, 'src/alpha.ts');
    const incremental = await cache.getAsync(root);
    assert.ok(incremental !== null);
    assert.ok(incremental.files.some((file) => file.rel.endsWith('alpha.ts')));
    assert.match(incremental.fileText.get('src/alpha.ts') ?? '', /v2/u);

    // 新增文件 ⇒ 文件集合变，增量器拒绝 ⇒ 全量重建。
    writeFileSync(join(root, 'src/gamma.ts'), 'export const GAMMA = 3;\n', 'utf8');
    cache.watch.markChanged(root, 'src/gamma.ts');
    const rebuilt = await cache.getAsync(root);
    assert.equal(rebuilt?.files.length, 3);

    // 删除文件 ⇒ stat 失败 ⇒ 回落全量重建。
    rmSync(join(root, 'src/gamma.ts'));
    cache.watch.markChanged(root, 'src/gamma.ts');
    const afterDelete = await cache.getAsync(root);
    assert.equal(afterDelete?.files.length, 2);

    // 变更路径超过上限 ⇒ 收敛为「只知道脏」哨兵，回落全量哈希。
    for (let index = 0; index < 1025; index += 1) {
      cache.watch.markChanged(root, `src/noise-${String(index)}.ts`);
    }
    assert.equal(cache.watch.changedPaths(root), undefined);
    const afterNoise = await cache.getAsync(root);
    assert.equal(afterNoise?.files.length, 2);
  } finally {
    cache.dispose();
  }
});

test('同步 get 过期：先返回旧语料并调度后台预热（同 root 去重）', async () => {
  const root = newRoot();
  const cache = new CorpusIndexCache({ watch: false, idleMs: 0, ttlMs: 0 });
  try {
    // 从未建过 ⇒ null + 调度预热。
    assert.equal(cache.get(root), null);
    // 第二次命中 warming 去重分支。
    assert.equal(cache.get(root), null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const warmed = cache.get(root);
    assert.ok(warmed !== null);
    // 过期后仍返回旧语料（stale-while-revalidate）。
    const stale = cache.get(root);
    assert.equal(stale, warmed);
    await new Promise<void>((resolve) => setImmediate(resolve));
  } finally {
    cache.dispose();
  }
});

test('空闲淘汰：sweepIdle 释放超时条目并通知 onEvict；idleMs=0 关闭', async () => {
  const root = newRoot();
  const evicted: string[] = [];
  const cache = new CorpusIndexCache({
    watch: true,
    idleMs: 60_000,
    onEvict: (key) => evicted.push(key),
  });
  try {
    assert.ok((await cache.getAsync(root)) !== null);
    assert.equal(cache.sweepIdle(Date.now()), 0);
    assert.equal(cache.sweepIdle(Date.now() + 61_000), 1);
    assert.equal(cache.stats().entries, 0);
    assert.deepEqual(evicted, [root]);
  } finally {
    cache.dispose();
  }

  // idleMs 很小时定时器会自行触发 sweepIdle（不必等 10 分钟）。
  const timerRoot = newRoot();
  const timerCache = new CorpusIndexCache({ watch: false, idleMs: 20 });
  try {
    assert.ok((await timerCache.getAsync(timerRoot)) !== null);
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    assert.equal(timerCache.stats().entries, 0);
  } finally {
    timerCache.dispose();
  }

  const disabled = new CorpusIndexCache({ watch: false, idleMs: 0 });
  try {
    assert.equal(disabled.sweepIdle(Date.now() + 10_000_000), 0);
  } finally {
    disabled.dispose();
  }
});

test('预算驱逐：条数上限与字节上限都淘汰最久未访问条目', async () => {
  const first = newRoot();
  const second = newRoot();
  const evicted: string[] = [];
  const byEntries = new CorpusIndexCache({
    watch: false,
    idleMs: 0,
    maxEntries: 1,
    onEvict: (key) => evicted.push(key),
  });
  try {
    await byEntries.getAsync(first);
    await byEntries.getAsync(second);
    assert.equal(byEntries.stats().entries, 1);
    assert.deepEqual(evicted, [first]);
  } finally {
    byEntries.dispose();
  }

  const byBytes = new CorpusIndexCache({
    watch: false,
    idleMs: 0,
    maxBytes: 1,
    onEvict: (key) => evicted.push(key),
  });
  try {
    await byBytes.getAsync(first);
    await byBytes.getAsync(second);
    assert.equal(byBytes.stats().entries, 1);
    assert.equal(byBytes.stats().entries, 1);
  } finally {
    byBytes.dispose();
  }
});

test('失效语义：invalidate 软标记（下次复核复用）与 clear 硬删（必定重建）', async () => {
  const root = newRoot();
  const evicted: string[] = [];
  const cache = new CorpusIndexCache({
    watch: false,
    idleMs: 0,
    onEvict: (key) => evicted.push(key),
  });
  try {
    const cold = await cache.getAsync(root);
    cache.invalidate(root);
    // 内容未变 ⇒ 复核后复用同一语料对象。
    const reused = await cache.getAsync(root);
    assert.equal(reused, cold);
    // 缺省参数：标记全部条目。
    cache.invalidate();
    assert.equal(await cache.getAsync(root), cold);

    // 硬删指定 root：条目消失、下次重建。
    cache.clear(root);
    assert.deepEqual(evicted, [root]);
    assert.equal(cache.stats().entries, 0);
    const rebuilt = await cache.getAsync(root);
    assert.ok(rebuilt !== null);
    assert.notEqual(rebuilt, cold);

    // 硬删全部：逐个通知 onEvict。
    cache.clear();
    assert.equal(evicted.length, 2);
    assert.equal(cache.stats().entries, 0);
  } finally {
    cache.dispose();
  }
});

test('索引不可用（根不存在）时 fail-closed 返回 null 而不抛错', async () => {
  const root = newRoot();
  const missing = join(root, 'no-such-dir');
  const cache = new CorpusIndexCache({ watch: false, idleMs: 0 });
  try {
    const result = await cache.getAsync(missing);
    assert.equal(result, null);
    assert.equal(cache.get(missing), null);
  } finally {
    cache.dispose();
  }
});
