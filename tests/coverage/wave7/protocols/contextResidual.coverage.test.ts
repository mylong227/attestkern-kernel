/**
 * wave7 / cov-x：上下文域残余分支（语料增量 / 索引缓存 / 外溢器 / 混合排序 / 遍历闸）。
 *
 * 语料一律建在 `attestkern-cov-x-` 临时目录；索引缓存用「注入缓存条目」制造
 * 「内容签名过期但产物哈希一致」这一真实边界（reparsed === 0 的收敛路径）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';
import type { CacheEntry } from '../../../../src/kernel/context/corpusIndexFactory.ts';
import type { HybridRankInput } from '../../../../src/kernel/context/hybridRanker.ts';
import type { SpillPort } from '../../../../src/contracts/ports/memory/spill/spillPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import { CorpusIncrementalUpdater } from '../../../../src/kernel/context/corpusIncrementalUpdater.ts';
import { CorpusIndexCache } from '../../../../src/kernel/context/corpusIndexCache.ts';
import { CorpusIndexFactory } from '../../../../src/kernel/context/corpusIndexFactory.ts';
import { CorpusWalker } from '../../../../src/kernel/context/corpusWalker.ts';
import { HybridRanker } from '../../../../src/kernel/context/hybridRanker.ts';
import { ToolResultSpiller } from '../../../../src/kernel/context/toolResultSpiller.ts';

/** 建一个 `attestkern-cov-x-` 临时工作区并写入两个源文件。 */
const workspaceOf = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-x-context-'));
  writeFileSync(join(dir, 'alpha.ts'), 'export const alpha = (value: number): number => value + 1;\n');
  writeFileSync(join(dir, 'beta.ts'), 'export const beta = (text: string): string => text.trim();\n');
  return dir;
};

/** 全量建索引；失败直接让用例红（临时目录必然可索引）。 */
const freshCorpusOf = (root: string) => {
  const built = new CorpusIndexFactory().buildFresh(root);
  assert.notEqual(built, null);
  return built!;
};

test('CorpusIncrementalUpdater：缺前提（无上次语料 / 无产物表 / full 档）一律不增量', () => {
  const root = workspaceOf();
  try {
    const updater = new CorpusIncrementalUpdater({ light: true });
    const { corpus, artifacts } = freshCorpusOf(root);
    const hashes = new Map([...artifacts].map(([rel, artifact]) => [rel, artifact.hash] as const));
    assert.equal(updater.update(root, undefined, artifacts, hashes), null);
    assert.equal(updater.update(root, corpus, undefined, hashes), null);
    const full = new CorpusIncrementalUpdater({ light: false });
    assert.equal(full.update(root, corpus, artifacts, hashes), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIncrementalUpdater：文件集合变化时一律回落全量（不猜槽位）', () => {
  const root = workspaceOf();
  try {
    const updater = new CorpusIncrementalUpdater({ light: true });
    const { corpus, artifacts } = freshCorpusOf(root);
    const hashes = new Map([...artifacts].map(([rel, artifact]) => [rel, artifact.hash] as const));
    hashes.delete('beta.ts');
    assert.equal(updater.update(root, corpus, artifacts, hashes), null, '数量不同 ⇒ null');
    hashes.set('gamma.ts', '0123456789abcdef');
    assert.equal(updater.update(root, corpus, artifacts, hashes), null, '同名数量但集合不同 ⇒ null');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIncrementalUpdater：变更文件不可读时交回全量路径（返回 null）', () => {
  const root = workspaceOf();
  try {
    const updater = new CorpusIncrementalUpdater({ light: true });
    const { corpus, artifacts } = freshCorpusOf(root);
    const hashes = new Map([...artifacts].map(([rel, artifact]) => [rel, artifact.hash] as const));
    hashes.set('alpha.ts', 'deadbeef');
    unlinkSync(join(root, 'alpha.ts'));
    assert.equal(updater.update(root, corpus, artifacts, hashes), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIncrementalUpdater：内容变化时仅重解析变化文件，符号数变化则重建符号索引', () => {
  const root = workspaceOf();
  try {
    const updater = new CorpusIncrementalUpdater({ light: true, bm25K1: 1.2, bm25B: 0.6 });
    const { corpus, artifacts } = freshCorpusOf(root);
    writeFileSync(
      join(root, 'alpha.ts'),
      'export const alpha = (value: number): number => value + 1;\nexport const gamma = (): number => 2;\n',
    );
    const hashes = new Map([...artifacts].map(([rel, artifact]) => [rel, artifact.hash] as const));
    const alpha = artifacts.get('alpha.ts');
    assert.notEqual(alpha, undefined);
    hashes.set('alpha.ts', '0123456789abcdef');
    const updated = updater.update(root, corpus, artifacts, hashes);
    assert.notEqual(updated, null);
    assert.equal(updated!.reparsed, 1);
    assert.notEqual(updated!.corpus, corpus);
    assert.deepEqual(
      updated!.corpus.files.map((record) => record.rel),
      corpus.files.map((record) => record.rel),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CorpusIndexCache：签名过期但产物哈希一致时走 reparsed === 0 的收敛路径', () => {
  const root = workspaceOf();
  const cache = new CorpusIndexCache({ ttlMs: 0, idleMs: 0, watch: false });
  try {
    const { corpus, artifacts } = freshCorpusOf(root);
    const entries = (cache as unknown as { cache: Map<string, CacheEntry> }).cache;
    entries.set(
      root,
      CorpusIndexFactory.makeEntry(corpus, artifacts, Date.now() - 60_000, 'stale-content-sig', 'stale-stat-sig'),
    );
    type Revalidate = { revalidate(target: string): IndexedCorpus | null };
    const internals = cache as unknown as Revalidate;
    const first = internals.revalidate(root);
    assert.notEqual(first, null);
    assert.equal(first, corpus);
    // 第二次：内容真的变了 ⇒ 走增量重建（reparsed > 0）并把新签名写回。
    writeFileSync(join(root, 'beta.ts'), 'export const beta = (text: string): string => text.trim() + "!";\n');
    const second = internals.revalidate(root);
    assert.notEqual(second, null);
    assert.notEqual(second, corpus);
    assert.equal(cache.stats().misses, 1);
    assert.ok(cache.stats().hits >= 1);
  } finally {
    cache.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test('ToolResultSpiller：失败结果替换 error（而非丢失失败原因）', async () => {
  const port: SpillPort = {
    name: 'cov-x-memory',
    spill: async (content: string) => ({ id: 'spill://cov-x/1', bytes: Buffer.byteLength(content) }),
    read: async () => undefined,
  };
  const spiller = new ToolResultSpiller(port, { maxInlineBytes: 16, previewBytes: 8 });
  const failed: ToolResult = { callId: 'call-1', ok: false, error: 'E'.repeat(120) };
  const spilled = await spiller.apply('read_file', failed, 'sess-1');
  assert.equal(spilled.ok, false);
  assert.match(spilled.error ?? '', /spill:\/\/cov-x\/1/u);
  assert.equal(spilled.output, undefined);
});

test('ToolResultSpiller：命令类工具走「错误优先」压缩预览', async () => {
  const port: SpillPort = {
    name: 'cov-x-memory',
    spill: async (content: string) => ({ id: 'spill://cov-x/2', bytes: Buffer.byteLength(content) }),
    read: async () => undefined,
  };
  const spiller = new ToolResultSpiller(port, { maxInlineBytes: 32, previewBytes: 64 });
  const noisy = Array.from({ length: 200 }, (_, index) => `line ${String(index)} ok`).join('\n');
  const result: ToolResult = {
    callId: 'call-2',
    ok: true,
    output: `${noisy}\nERROR: boom\n${noisy}`,
  };
  const spilled = await spiller.apply('shell', result, 'sess-1');
  assert.equal(spilled.ok, true);
  assert.match(spilled.output ?? '', /boom/u);
  assert.match(spilled.output ?? '', /spill:\/\/cov-x\/2/u);
});

test('HybridRanker：图信号开启但无符号 seed ⇒ 不加图路（空数组短路）', () => {
  const corpus = {
    root: '/cov-x',
    morph: true,
    symbols: [],
    files: [],
    symbolIndex: { tokenCount: 0, slotCount: 0 },
    fileIndex: { tokenCount: 0 },
    symbolSpectra: [],
    fileText: new Map<string, string>(),
    codeGraph: undefined,
    truncated: false,
    skippedLargeFiles: 0,
  } as unknown as IndexedCorpus;
  const input = {
    root: '/cov-x',
    corpus,
    knobs: {
      mergeSymbols: false,
      chunkRecall: false,
      graphSignal: true,
      graphWeight: 0.5,
      rrfK: 60,
      semWeight: 1,
      fileK: 5,
      symK: 5,
      bm25Floor: 0,
    },
    bm25SymIds: [],
    bm25FileIds: [],
    semanticHits: [],
  } as unknown as HybridRankInput;
  const ranked = new HybridRanker().rank(input);
  assert.deepEqual(ranked.files, []);
});

test('HybridRanker：第四路构建异常时 fail-closed 跳过（不崩主流程）', () => {
  const corpus = { symbols: [null] } as unknown as IndexedCorpus;
  const input = {
    root: join(tmpdir(), 'attestkern-cov-x-hybrid'),
    corpus,
    knobs: {
      mergeSymbols: false,
      chunkRecall: false,
      graphSignal: true,
      graphWeight: 0.5,
      rrfK: 60,
      semWeight: 1,
      fileK: 5,
      symK: 5,
      bm25Floor: 0,
    },
    bm25SymIds: ['sym:0'],
    bm25FileIds: [],
    semanticHits: [],
  } as unknown as HybridRankInput;
  assert.deepEqual(new HybridRanker().rank(input).files, []);
});

test('CorpusWalker：根是普通文件时抛可行动错误（不伪装成空语料）', () => {
  const root = workspaceOf();
  try {
    assert.throws(
      () => new CorpusWalker().walk({ root: join(root, 'alpha.ts'), absRoot: root, out: [] }),
      /语料根不是目录/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
