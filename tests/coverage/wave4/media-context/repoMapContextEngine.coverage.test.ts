/**
 * 覆盖补测：`src/kernel/context/repoMap/repoMapContextEngine.ts`（生产 repo-map 门面）。
 *
 * 覆盖点：禁用 / 空查询 / 空语料早退、memo 命中与 null 结果记忆、三种载荷档位、
 * 覆盖度注记、缓存命中率出口、软 / 硬失效两条路径、分块召回项构造、
 * 混合检索（语义索引 + 精排 + fail-closed 回落与回落计数）、查询异常收敛为 null。
 *
 * 嵌入端口用**确定性哈希向量**替身（维度 8），不加载任何模型；语料来自临时目录。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import { CacheHitRateCollector } from '../../../../src/kernel/context/repoMap/cacheHitRateCollector.ts';
import { RepoMapContextEngine } from '../../../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import { ContextEngine } from '../../../../src/kernel/context/contextEngine.ts';
import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';
import type { Embedding } from '../../../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';

const roots: string[] = [];

/** 建临时工作区。 */
const workspaceOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-o-'));
  roots.push(root);
  const files: Record<string, string> = {
    'src/alpha.ts': [
      'export const alphaRenderer = (value: number): number => value + 1;',
      'export const alphaParser = (text: string): string => text.trim();',
      '',
    ].join('\n'),
    'src/beta.ts': [
      'export const betaRenderer = (value: string): string => value.toUpperCase();',
      'export class BetaPipeline { public static beta(): number { return 2; } }',
      '',
    ].join('\n'),
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content, 'utf8');
  }
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 确定性哈希向量（无模型、无网络）。 */
class FakeEmbedding implements EmbeddingPort {
  public readonly dim = 8;
  public fail = false;

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    if (this.fail) throw new Error('embedding offline');
    return texts.map((text) => {
      const vector = new Array<number>(this.dim).fill(0);
      for (let index = 0; index < text.length; index += 1) {
        const slot = index % this.dim;
        vector[slot] = (vector[slot] ?? 0) + (text.charCodeAt(index) % 17);
      }
      const norm = Math.sqrt(vector.reduce((total, value) => total + value * value, 0)) || 1;
      return vector.map((value) => value / norm);
    });
  }
}

/** 语言无关的静态假语料（只用于 withCoverageNote 的标记分支）。 */
const corpusWith = (truncated: boolean, skippedLargeFiles: number): IndexedCorpus =>
  ({
    root: '/tmp/x',
    morph: true,
    symbols: [],
    files: [],
    symbolIndex: undefined,
    fileIndex: undefined,
    symbolSpectra: [],
    codeGraph: { n: 0, adj: [] },
    fileText: new Map(),
    truncated,
    skippedLargeFiles,
  }) as unknown as IndexedCorpus;

/**
 * 等语料冷建完成：`CorpusIndexCache.get` 是 stale-while-revalidate，首次调用只调度后台重建
 * 并返回 null（诚实降档）；这里轮询到非 null 再断言，避免把「首步看不到」当成失败。
 */
const warmCorpus = async (engine: RepoMapContextEngine, root: string): Promise<string> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const text = engine.getRepoMapContext(root, 'warmup');
    if (text !== null) return text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('corpus warm timeout');
};

test('getRepoMapContext：禁用 / 空根 / 空查询 / 空语料早退', () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  assert.equal(engine.getRepoMapContext(root, 'query', { enabled: false }), null);
  assert.equal(engine.getRepoMapContext('', 'query'), null);
  assert.equal(engine.getRepoMapContext(root, '   '), null);
  assert.equal(engine.getRepoMapContext(join(root, 'no-such-dir'), 'query'), null);
});

test('getRepoMapContext：默认载荷产出上下文，重复查询命中 memo', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  await warmCorpus(engine, root);
  const text = engine.getRepoMapContext(root, 'alphaRenderer');
  assert.ok(text !== null);
  assert.match(text, /# Repo Map|alpha/iu);
  const again = engine.getRepoMapContext(root, 'alphaRenderer');
  assert.equal(again, text, '同键重复查询必须命中 memo（逐字相同）');
  const stats = engine.cacheStats();
  assert.ok((stats['RepoMapMemo']?.hits ?? 0) >= 1);
  assert.ok((stats['CorpusIndexCache']?.samples ?? 0) >= 2);
});

test('CacheHitRateCollector：按缓存名聚合命中率，快照按名排序', () => {
  const collector = new CacheHitRateCollector();
  assert.deepEqual(collector.snapshot(), {});

  collector.record('b', true);
  collector.record('b', false);
  collector.record('a', true);
  const snapshot = collector.snapshot();
  assert.deepEqual(Object.keys(snapshot), ['a', 'b']);
  assert.deepEqual(snapshot['a'], { hits: 1, misses: 0, samples: 1, hitRate: 1 });
  assert.deepEqual(snapshot['b'], { hits: 1, misses: 1, samples: 2, hitRate: 0.5 });
});

test('CacheHitRateCollector.reset：清空全部计数', () => {
  const collector = new CacheHitRateCollector();
  collector.record('a', true);
  collector.reset();
  assert.deepEqual(collector.snapshot(), {});
});

test('cacheStats：每个引擎独立计数，命中和缓存清理不改写历史快照', async () => {
  const engine = new RepoMapContextEngine();
  const other = new RepoMapContextEngine();
  const root = workspaceOf();
  assert.deepEqual(engine.cacheStats(), {});
  const text = await warmCorpus(engine, root);
  const first = engine.cacheStats();
  assert.equal(engine.getRepoMapContext(root, 'warmup'), text);
  const second = engine.cacheStats();
  assert.deepEqual(first['RepoMapMemo'], { hits: 0, misses: 1, samples: 1, hitRate: 0 });
  assert.deepEqual(second['RepoMapMemo'], { hits: 1, misses: 1, samples: 2, hitRate: 0.5 });
  assert.deepEqual(other.cacheStats(), {});
  engine.clear();
  assert.deepEqual(engine.cacheStats(), second);
});

test('getRepoMapContext：full / degrade / tiered 三种载荷档位与显式旋钮', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  await warmCorpus(engine, root);
  for (const payloadShape of ['full', 'tiered', 'degrade'] as const) {
    const text = engine.getRepoMapContext(root, 'renderer', {
      payloadShape,
      fileK: 2,
      symK: 4,
      rerank: true,
      rerankFloor: 1,
      prf: true,
      layered: true,
    });
    assert.ok(text !== null, `${payloadShape} 档必须产出文本`);
  }
});

test('getRepoMapContext：查询抛错 ⇒ 收敛为 null，且第二次直接命中 null memo', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  await warmCorpus(engine, root);
  const spy = vi.spyOn(ContextEngine, 'query').mockImplementation(() => {
    throw new Error('query exploded');
  });
  try {
    assert.equal(engine.getRepoMapContext(root, 'alpha'), null);
    assert.equal(engine.getRepoMapContext(root, 'alpha'), null);
  } finally {
    spy.mockRestore();
  }
});

test('withCoverageNote：截断 / 超大文件注记，无标记时逐字返回', () => {
  const plain = 'repo-map';
  assert.equal(RepoMapContextEngine.withCoverageNote(plain, corpusWith(false, 0)), plain);
  const truncated = RepoMapContextEngine.withCoverageNote(plain, corpusWith(true, 0));
  assert.match(truncated, /语料遍历达上限/u);
  const skipped = RepoMapContextEngine.withCoverageNote(plain, corpusWith(false, 3));
  assert.match(skipped, /另有 3 个单文件超过/u);
  const both = RepoMapContextEngine.withCoverageNote(plain, corpusWith(true, 1));
  assert.match(both, /语料遍历达上限/u);
  assert.match(both, /另有 1 个单文件超过/u);
});

test('buildChunkItems：由语料产出分块召回项；invalidate / clear 两条失效路径可用', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  const corpus = new ContextEngine().indexCorpus(root);
  const items = engine.buildChunkItems(corpus);
  assert.ok(items.length > 0);

  await warmCorpus(engine, root);
  engine.invalidate(root);
  engine.invalidate();
  assert.ok(engine.getRepoMapContext(root, 'alpha') !== null);
  engine.clear(root);
  await warmCorpus(engine, root);
  engine.clear();
  await warmCorpus(engine, root);
  assert.ok(engine.getRepoMapContext(root, 'alpha') !== null);
});

test('getHybridRepoMapContext：空根 / 空查询 / 空语料早退', async () => {
  const engine = new RepoMapContextEngine();
  const embedding = new FakeEmbedding();
  assert.equal(await engine.getHybridRepoMapContext('', 'q', embedding), null);
  assert.equal(await engine.getHybridRepoMapContext(workspaceOf(), '  ', embedding), null);
  assert.equal(
    await engine.getHybridRepoMapContext(join(workspaceOf(), 'missing'), 'q', embedding),
    null,
  );
});

test('getHybridRepoMapContext：语义路正常融合（默认 + 精排 + 载荷档位）', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  await warmCorpus(engine, root);
  const embedding = new FakeEmbedding();
  const text = await engine.getHybridRepoMapContext(root, 'alphaRenderer', embedding);
  assert.ok(text !== null);
  const reranked = await engine.getHybridRepoMapContext(root, 'alphaRenderer', embedding, {
    rerank: true,
    rerankFloor: 1,
    payloadShape: 'full',
    chunkRecall: true,
    fullFileDoc: true,
    docMode: 'id',
  });
  assert.ok(reranked !== null);
  const degraded = await engine.getHybridRepoMapContext(root, 'betaRenderer', embedding, {
    payloadShape: 'degrade',
    graphSignal: true,
    mergeSymbols: false,
  });
  assert.ok(degraded !== null);
  const scoped = await engine.getHybridRepoMapContext(root, 'betaRenderer', embedding, {
    fileK: 5,
    rerank: true,
  });
  assert.ok(scoped !== null);
  assert.equal(engine.semanticFallbackTotal(), 0);
});

test('getHybridRepoMapContext：嵌入失败 ⇒ fail-closed 回落纯 BM25，首次 warn 后续 debug', async () => {
  const engine = new RepoMapContextEngine();
  const root = workspaceOf();
  await warmCorpus(engine, root);
  const embedding = new FakeEmbedding();
  embedding.fail = true;
  const first = await engine.getHybridRepoMapContext(root, 'alphaRenderer', embedding);
  assert.ok(first !== null, '语义失败仍返回纯 BM25 上下文');
  const second = await engine.getHybridRepoMapContext(root, 'alphaRenderer', embedding);
  assert.ok(second !== null);
  assert.equal(engine.semanticFallbackTotal(), 2, '回落必须计数（不静默）');
});
