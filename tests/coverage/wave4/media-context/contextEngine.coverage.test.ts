/**
 * 覆盖补测：`src/kernel/context/contextEngine.ts`（索引 / 查询 / 竞品 baseline）。
 *
 * 既有 corpus 用例覆盖了同步索引与异步等价；本文件补：light / full 两档的产物差异、
 * full 档预算护栏（隐式预算拒跑、显式预算放行）、大语料告警、产物接收器、
 * 异步分块（含 chunkFiles<=0 与两个 BM25 分块循环）、查询旋钮全集
 * （prf / graph / layered / rerank / k1 / b / fileK / symK）、竞品 baseline 的边界。
 *
 * 夹具是临时目录里生成的最小 TS 文件——不读仓库自身语料，测试可独立重复。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'vitest';

import { ContextEngine } from '../../../../src/kernel/context/contextEngine.ts';
import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';
import { Bm25Index } from '../../../../src/kernel/search/bm25Index.ts';
import type { FileRecord } from '../../../../src/kernel/context/contextEngine/fileRecord.ts';

const roots: string[] = [];

/** 建临时工作区并写入文件（返回根与相对路径）。 */
const workspaceOf = (files: Readonly<Record<string, string>>): { readonly root: string; readonly rels: readonly string[] } => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-o-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const absolute = join(root, rel);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, 'utf8');
  }
  return { root, rels: Object.keys(files) };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 两文件的最小语料（含可被 BM25 命中的符号名）。 */
const fixture = (): { readonly root: string; readonly rels: readonly string[] } =>
  workspaceOf({
    'src/alpha.ts': [
      'export const alphaRenderer = (value: number): number => value + 1;',
      'export const alphaParser = (text: string): string => text.trim();',
      'export interface AlphaShape { readonly alpha: number }',
      '',
    ].join('\n'),
    'src/beta.ts': [
      'export const betaRenderer = (value: string): string => value.toUpperCase();',
      'export class BetaPipeline { public static beta(): number { return 2; } }',
      '',
    ].join('\n'),
  });

/** 大语料：17 文件 × 20 符号（异步索引的两个 BM25 分块循环各跨一次边界）。 */
const bigFixture = (): { readonly root: string; readonly rels: readonly string[] } => {
  const files: Record<string, string> = {};
  for (let file = 0; file < 17; file += 1) {
    const lines: string[] = [];
    for (let symbol = 0; symbol < 20; symbol += 1) {
      lines.push(`export const bigSymbol${String(file)}x${String(symbol)} = (value: number): number => value + ${String(symbol)};`);
    }
    files[`src/big${String(file)}.ts`] = lines.join('\n');
  }
  return workspaceOf(files);
};

test('indexCorpus：light 档产物（空频谱 / 空代码图 / morph 生效）', () => {
  const { root, rels } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  assert.equal(corpus.root, root);
  assert.equal(corpus.morph, true);
  assert.deepEqual([...corpus.files].map((file) => file.rel).sort(), [...rels].sort());
  assert.ok(corpus.symbols.length >= 4);
  assert.deepEqual(corpus.symbolSpectra, []);
  assert.deepEqual(corpus.codeGraph, { n: 0, adj: [] });
  assert.equal(corpus.truncated, false);
  assert.equal(corpus.skippedLargeFiles, 0);
});

test('indexCorpus：产物接收器收到逐文件产物', () => {
  const { root } = fixture();
  const sink = new Map<string, { readonly rel: string }>();
  new ContextEngine().indexCorpus(root, { artifactSink: sink as never });
  assert.ok(sink.size >= 2);
});

test('indexCorpus：full 档构建频谱与代码图，并按显式告警阈值触发告警分支', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root, {
    light: false,
    fullModeWarnBytes: 1,
    bm25K1: 1.2,
    bm25B: 0.5,
  });
  assert.equal(corpus.symbolSpectra.length, corpus.symbols.length);
  assert.ok(corpus.symbolSpectra.length > 0);
  assert.ok(corpus.codeGraph.n >= 0);
});

test('indexCorpus：full 档隐式预算被截断 ⇒ 拒跑（不静默只索引一半）', () => {
  const { root } = fixture();
  assert.throws(
    () => new ContextEngine().indexCorpus(root, { light: false, maxFiles: 1 }),
    /full 模式语料超出上限/u,
  );
});

test('indexCorpus：full 档显式预算允许截断（调用方已确认代价）', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root, {
    light: false,
    maxFiles: 1,
    maxTotalBytes: 1024,
    fullModeWarnBytes: 1024 * 1024,
  });
  assert.equal(corpus.truncated, true);
  assert.equal(corpus.files.length, 1);
});

test('indexCorpus：单文件超上限如实计入 skippedLargeFiles', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root, { maxFileBytes: 16 });
  assert.ok(corpus.skippedLargeFiles >= 2);
});

test('indexCorpus：full 档小语料不触发告警分支（默认阈值）', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root, { light: false, maxTotalBytes: 1024 * 1024 });
  assert.equal(corpus.truncated, false);
  assert.ok(corpus.symbolSpectra.length > 0);
});

test('indexCorpusAsync：与同步路径同产物，chunkFiles<=0 按 1 处理；显式单文件上限也转发', async () => {
  const { root } = fixture();
  const engine = new ContextEngine();
  const sync = engine.indexCorpus(root);
  const asyncCorpus = await engine.indexCorpusAsync(root, { maxFileBytes: 1024 * 1024 }, 0);
  assert.deepEqual(
    [...asyncCorpus.files].map((file) => file.rel),
    [...sync.files].map((file) => file.rel),
  );
  assert.deepEqual(
    asyncCorpus.symbols.map((symbol) => `${symbol.file}:${symbol.name}`),
    sync.symbols.map((symbol) => `${symbol.file}:${symbol.name}`),
  );
  assert.equal(asyncCorpus.truncated, false);
});

test('indexCorpusAsync：大语料跨过两个 BM25 分块边界仍可查询', async () => {
  const { root, rels } = bigFixture();
  const corpus = await new ContextEngine().indexCorpusAsync(root, {}, 2);
  assert.equal(corpus.files.length, rels.length);
  assert.ok(corpus.symbols.length > 256);
  assert.ok(corpus.fileIndex.search(Bm25Index.tokenize('bigSymbol0x1'), 5).length > 0);
});

test('indexCorpusAsync：full 档隐式预算被截断 ⇒ 拒绝（与同步同一护栏）', async () => {
  const { root } = fixture();
  await assert.rejects(
    () => new ContextEngine().indexCorpusAsync(root, { light: false, maxFiles: 1 }),
    /full 模式语料超过预算/u,
  );
});

test('query：默认旋钮产出大纲 + 符号签名 + token 计数', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  const result = ContextEngine.query(corpus, 'alphaRenderer');
  assert.match(result.context, /# Repo Map \(relevant files\)/u);
  assert.match(result.context, /# Relevant Symbols/u);
  assert.ok(result.tokens > 0);
  assert.ok(result.files.length > 0);
  assert.ok(result.symbols.some((symbol) => symbol.name.includes('alpha')));
});

test('query：PRF / 图 / 分层 / 精排 / BM25 覆盖 / 预算旋钮全部显式打开', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  const result = ContextEngine.query(corpus, 'renderer beta', {
    prf: true,
    graph: true,
    layered: true,
    rerank: true,
    rerankFloor: 1,
    fileK: 2,
    symK: 5,
    bm25K1: 1.1,
    bm25B: 0.6,
  });
  assert.match(result.context, /# Repo Map/u);
  assert.ok(result.files.length <= 2);
  assert.ok(result.symbols.length <= 5);
});

test('query：无命中查询仍返回结构完整的大纲（空符号段）', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  const result = ContextEngine.query(corpus, 'zzzz-unmatched-token');
  assert.ok(result.tokens > 0);
  assert.equal(result.symbols.length, 0);
  assert.equal(result.files.length, 0);
});

test('wholeCorpusTokens：累加全部文件 token', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  const expected = corpus.files.reduce((total, file) => total + file.tokens, 0);
  assert.equal(ContextEngine.wholeCorpusTokens(corpus), expected);
});

test('grepTopKFiles：默认 k / morph 关 / 缺失正文三条路径', () => {
  const { root } = fixture();
  const engine = new ContextEngine();
  const corpus = engine.indexCorpus(root);
  const hits = ContextEngine.grepTopKFiles(corpus, 'export');
  assert.ok(hits.length > 0);
  assert.ok(hits.every((rel) => corpus.fileText.has(rel)));

  const noMorph = engine.indexCorpus(root, { morph: false });
  assert.equal(noMorph.morph, false);
  assert.ok(ContextEngine.grepTopKFiles(noMorph, 'export').length > 0);

  const fakeFiles: readonly FileRecord[] = [
    { rel: 'ghost.ts', tokens: 10 },
    { rel: 'real.ts', tokens: 20 },
  ];
  const ghostSearch = {
    search: (): readonly { readonly id: number; readonly score: number }[] => [
      { id: 0, score: 1 },
      { id: 7, score: 1 },
    ],
  };
  const fakeCorpus = {
    ...corpus,
    files: fakeFiles,
    fileText: new Map([['real.ts', 'x']]),
    fileIndex: ghostSearch,
    morph: false,
  } as unknown as IndexedCorpus;
  assert.deepEqual(ContextEngine.grepTopKFiles(fakeCorpus, 'ghost'), [], '缺正文 / 越界 id 都不计入');
  assert.equal(ContextEngine.grepTopKWholeFileTokens(fakeCorpus, 'ghost'), 0);
});

test('grepTopKWholeFileTokens：按命中文件累加 token', () => {
  const { root } = fixture();
  const corpus = new ContextEngine().indexCorpus(root);
  const tokens = ContextEngine.grepTopKWholeFileTokens(corpus, 'export');
  assert.ok(tokens > 0);
  assert.ok(tokens <= ContextEngine.wholeCorpusTokens(corpus));
});
