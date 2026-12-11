/**
 * M89 内部缓存一致性判据：
 *  - SemanticIndexCache 命中续命（LRU）：热点 root 的语义索引不再被 FIFO 逐出
 *    （与 CorpusIndexCache / EmbeddingContentCache / TokenCountCache 的 lastAccess 口径对齐）；
 *  - CorpusIndexCache.clear 同步通知 onEvict（硬清后旧语料的语义索引条目不再残留占位）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'vitest';

import { CorpusIndexCache } from '../../src/kernel/context/corpusIndexCache.ts';
import { CorpusWatchRegistry } from '../../src/kernel/context/corpusWatchRegistry.ts';
import { SemanticIndexCache } from '../../src/kernel/context/semanticIndexCache.ts';
import { RecallKnobs } from '../../src/kernel/context/recallKnobs.ts';
import type { IndexedCorpus } from '../../src/kernel/context/contextEngine.ts';
import type { Embedding } from '../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../src/contracts/ports/model/embedding/embeddingPort.ts';

/** 最小可索引语料（一个符号即够构建语义索引）。 */
const buildRoot = (tag: string): string => {
  const root = mkdtempSync(join(tmpdir(), `attestkern-m89-${tag}-`));
  const absolute = join(root, 'src', 'alpha.ts');
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(
    absolute,
    ['export class Alpha {', '  public run(): number {', '    return 1;', '  }', '}', ''].join('\n'),
    'utf8',
  );
  return root;
};

/** 确定性伪嵌入（与 diskCachedEmbedding.test 同型）。 */
class FakeEmbedding implements EmbeddingPort {
  public readonly dim = 4;
  public readonly modelId = 'fake-model';
  /** 回源调用次数（重建判据读数）。 */
  public calls = 0;

  /**
   * @param texts 文本列表。
   * @returns 确定性向量（长度铺满维度）。
   */
  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    this.calls += 1;
    return texts.map((t) => new Array<number>(this.dim).fill(t.length));
  }
}

/** 临时根目录登记（afterEach 统一清理）。 */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
  roots.length = 0;
});

/** 构建真实语料（经 CorpusIndexCache 的冷启动路径）。 */
const buildCorpus = async (tag: string): Promise<IndexedCorpus> => {
  const root = buildRoot(tag);
  roots.push(root);
  const cache = new CorpusIndexCache({ watch: false, idleMs: 0 });
  const corpus = await cache.getAsync(root);
  assert.ok(corpus !== null, '语料构建必须成功');
  return corpus;
};

test('m89-semantic-lru: 命中续命——刚用过的索引不被后续插入逐出', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  const knobs = new RecallKnobs({});
  const corpus = await buildCorpus('lru');
  // 装满缓存（MAX_ENTRIES = 16）：键 = root 维度区分。
  const rootsOf = (count: number): string[] =>
    Array.from({ length: count }, (_v, i) => `/ws-${String(i)}`);
  const allRoots = rootsOf(16);
  for (const keyRoot of allRoots) {
    await cache.get(keyRoot, corpus, embedding, knobs);
  }
  const buildsBefore = embedding.calls;
  // 触碰最早插入的 key-0（LRU 续命）。
  await cache.get(allRoots[0] ?? '', corpus, embedding, knobs);
  assert.equal(embedding.calls, buildsBefore, '触碰必须命中既有索引（不重建）');
  // 再插入一个新键触发驱逐：LRU 下被逐出的应是「最久未用」的 key-1，而非刚触碰的 key-0。
  await cache.get('/ws-new', corpus, embedding, knobs);
  const buildsAfterInsert = embedding.calls;
  await cache.get(allRoots[0] ?? '', corpus, embedding, knobs);
  assert.equal(
    embedding.calls,
    buildsAfterInsert,
    '刚触碰的索引必须撑过新插入引发的驱逐（LRU；FIFO 会把它逐出重建）',
  );
});

test('m89-semantic-lru: 驱逐仍然发生——最久未用的索引照样被逐出重建', async () => {
  let misses = 0;
  const cache = new SemanticIndexCache((hit) => {
    if (!hit) misses += 1;
  });
  const embedding = new FakeEmbedding();
  const knobs = new RecallKnobs({});
  const corpus = await buildCorpus('evict');
  await cache.get('/ev-a', corpus, embedding, knobs);
  const missesAfterFirst = misses;
  // 装满后继续插入：最旧的 /ev-a 必然被挤出（从未续命）。
  for (let i = 0; i < 20; i += 1) {
    await cache.get(`/ev-x${String(i)}`, corpus, embedding, knobs);
  }
  await cache.get('/ev-a', corpus, embedding, knobs);
  assert.ok(
    misses > missesAfterFirst,
    `最久未用索引必须被逐出并重建（驱逐机制不被续命破坏；实测 miss ${String(misses - missesAfterFirst)} 次）`,
  );
});

test('m89-corpus-onEvict: clear(root) 同步通知 onEvict（语义索引同步失效）', async () => {
  const evicted: string[] = [];
  const cache = new CorpusIndexCache({
    watch: false,
    idleMs: 0,
    onEvict: (root) => evicted.push(root),
  });
  const root = buildRoot('onEvictRoot');
  roots.push(root);
  await cache.getAsync(root);
  assert.equal(evicted.length, 0, '命中路径不得误报驱逐');
  cache.clear(root);
  assert.deepEqual(evicted, [root], '硬清必须同步通知 onEvict（与 sweepIdle/evict 同口径）');
});

test('m89-corpus-onEvict: clear() 全量清空逐 root 通知 onEvict', async () => {
  const evicted: string[] = [];
  const cache = new CorpusIndexCache({
    watch: false,
    idleMs: 0,
    onEvict: (root) => evicted.push(root),
  });
  const rootA = buildRoot('onEvictA');
  const rootB = buildRoot('onEvictB');
  roots.push(rootA, rootB);
  await cache.getAsync(rootA);
  await cache.getAsync(rootB);
  cache.clear();
  assert.equal(evicted.length, 2, '全量清空必须逐 root 通知');
  assert.ok(evicted.includes(rootA) && evicted.includes(rootB));
});

test('m90-watch-sentinel: 变更路径超上限收敛为哨兵（瞬时峰值不再无界）', () => {
  const registry = new CorpusWatchRegistry(false);
  const root = '/ws-sentinel';
  // 超过 MAX_PENDING_CHANGES 条后：集合收敛为空串哨兵（读取方全量复核），不再增长。
  for (let i = 0; i <= CorpusWatchRegistry.MAX_PENDING_CHANGES + 1; i += 1) {
    registry.markChanged(root, `src/file-${String(i)}.ts`);
  }
  assert.equal(
    registry.changedPaths(root),
    undefined,
    '超上限后必须返回 undefined（含哨兵 ⇒ 全量复核语义）',
  );
  // 恢复正常量级：新事件重新入列（哨兵被 clearDirty 前的普通复核路径重置）。
  registry.clearDirty(root);
  registry.markChanged(root, 'src/only-one.ts');
  const paths = registry.changedPaths(root);
  assert.ok(paths !== undefined && paths.size === 1, '清哨兵后恢复正常路径收集');
});

test('m90-watch-sentinel: 正常量级下路径收集不受影响', () => {
  const registry = new CorpusWatchRegistry(false);
  const root = '/ws-normal';
  for (let i = 0; i < 8; i += 1) {
    registry.markChanged(root, `src/f${String(i)}.ts`);
  }
  const paths = registry.changedPaths(root);
  assert.ok(paths !== undefined && paths.size === 8, '正常量级照常收集具体路径');
});
