/**
 * M121 检索复核哨兵收敛的回归（R21 性能轮）。
 *
 * 被改的形态：`tryStatReuse` stat 复核命中**回写非空 statSig**——watcher 干净也每 TTL
 * 重走全树 walk+stat（审计实测本仓 1675 文件 163ms/次、2400 文件 220ms，~0.09ms/文件
 * 线性；BM25 路在后台仍是同步事件循环停顿、hybrid 路内联进步延迟）。现命中**写空哨兵**
 * （watcher 为脏源，与 changedPaths 路径同口径）+ 每 10×TTL 周期硬核验（真 walk 对账，
 * 防 watcher 丢事件静默陈旧的安全网）。
 *
 * 本测试钉住三件事（判据 `m121-ttl-sentinel-converge`）：
 * ① 哨兵收敛：TTL 过期复核后条目 statSig === ''（随后续复核免全树 walk——安静仓库
 *    revalidate 163ms → <5ms 的机制面）；
 * ② 硬核验周期：10×TTL 到期后下一次复核强制真 walk（hardVerifySig 就位——安全网在岗）；
 * ③ 内容变更检测不变：真实改盘后复核仍产出新内容（watcher 脏路径与硬核验失配回落
 *    全量哈希重建的正确性语义，由既有 corpusIndexAsync/Incremental 套件端到端背书）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { CorpusIndexCache } from '../../src/kernel/context/corpusIndexCache.ts';
import { ContextEngine } from '../../src/kernel/context/contextEngine.ts';

/** 最小语料工作区（3 文件，覆盖索引建立 + 内容变更）。 */
const buildRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-ttl-sentinel-'));
  for (const [rel, text] of Object.entries({
    'src/alpha.ts': 'export const ALPHA = "alpha-answer";',
    'src/beta.ts': 'export const BETA = "beta-answer";',
    'src/gamma.ts': 'export const GAMMA = "gamma-answer";',
  })) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, text, 'utf8');
  }
  return root;
};

const wait = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
};

test('m121-ttl-sentinel-converge: TTL 过期复核后哨兵收敛（statSig === ""）', async () => {
  const root = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, ttlMs: 20 });
  try {
    const first = await cache.getAsync(root);
    assert.ok(first !== null, '冷启动应返回语料');
    // 冷建写入真实 statSig（待首验签名）。
    assert.ok((cache.statSigFor(root) ?? '').length > 0, '冷建后应为非空 statSig');
    // TTL 过期（20ms）→ 后台复核 → stat 预筛真 walk 一次 → 写空哨兵。
    await wait(60);
    const revalidated = await cache.getAsync(root);
    assert.ok(revalidated !== null);
    assert.equal(cache.statSigFor(root), '', '复核命中后应写空哨兵（watcher 为脏源）');
    assert.equal(cache.hardVerifySigFor(root) === undefined, false, '首验 walk 应记录硬核验对账基准');
    // 再次过期复核：哨兵态 + 硬核验未到期 ⇒ 免全树 walk（哨兵保持，语料照常复用）。
    await wait(60);
    const again = await cache.getAsync(root);
    assert.ok(again !== null);
    assert.equal(cache.statSigFor(root), '');
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('m121-ttl-sentinel-converge: 10×TTL 硬核验到期 ⇒ 强制真 walk 对账（安全网在岗）', async () => {
  const root = buildRoot();
  // ttlMs=1 ⇒ 10×TTL=10ms：任何后续复核都处于硬核验到期态（确定性触发，不依赖 fs.watch 时序）。
  const cache = new CorpusIndexCache({ idleMs: 0, ttlMs: 1 });
  try {
    const first = await cache.getAsync(root);
    assert.ok(first !== null);
    await wait(30);
    const second = await cache.getAsync(root);
    assert.ok(second !== null);
    assert.equal(cache.hardVerifySigFor(root) === undefined, false, '硬核验到期 ⇒ 真 walk 并记录对账签名');
    assert.equal(cache.statSigFor(root), '', '硬核验通过后仍写空哨兵');
    await wait(30);
    const third = await cache.getAsync(root);
    assert.ok(third !== null);
    assert.equal(cache.hardVerifySigFor(root) === undefined, false, '每次硬核验刷新对账签名');
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('m121-ttl-sentinel-converge: 内容变更检测不变（改盘后复核产出新内容）', async () => {
  const root = buildRoot();
  const cache = new CorpusIndexCache({ idleMs: 0, ttlMs: 20 });
  try {
    const first = await cache.getAsync(root);
    assert.ok(first !== null);
    // 真实改盘（watcher 应标脏走 changedPaths 路径；ttlMs=20 时硬核验 200ms 未到期，
    // fs.watch 丢事件的兜底由 ttlMs=1 的第 2 例确定性覆盖——此处不重复声称）。
    writeFileSync(join(root, 'src/delta.ts'), 'export const DELTA = "delta-answer";', 'utf8');
    await wait(60);
    const updated = await cache.getAsync(root);
    assert.ok(updated !== null);
    const hit = ContextEngine.query(updated, 'DELTA');
    assert.equal(hit.files.includes('src/delta.ts'), true, '改盘后复核必须产出新文件（正确性优先）');
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
