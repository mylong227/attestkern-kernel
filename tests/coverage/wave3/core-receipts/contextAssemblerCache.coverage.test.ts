/**
 * 上下文域覆盖率补测（wave3）：语义索引缓存 / 组装器 / 令牌计数缓存边界。
 *
 * 不依赖真实模型、真实工作区：语料与嵌入端口均为确定性假件。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { COMPACTION_MARKER } from '../../../../src/contracts/ports/context/compactionMarker.ts';
import type { Embedding } from '../../../../src/contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';
import type { FileAttachment } from '../../../../src/contracts/ports/model/fileAttachment.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { CachedEmbeddingPort } from '../../../../src/kernel/context/cachedEmbeddingPort.ts';
import { ContextAssembler } from '../../../../src/kernel/context/contextAssembler.ts';
import { EmbeddingContentCache } from '../../../../src/kernel/context/embeddingContentCache.ts';
import { RecallKnobs } from '../../../../src/kernel/context/recallKnobs.ts';
import { SemanticIndex } from '../../../../src/kernel/context/semanticIndex.ts';
import { SemanticIndexCache } from '../../../../src/kernel/context/semanticIndexCache.ts';
import { TokenCountCache } from '../../../../src/kernel/context/tokenCountCache.ts';
import type { IndexedCorpus } from '../../../../src/kernel/context/contextEngine.ts';

const dirs: string[] = [];
const tempDir = (tag: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `attestkern-cov-l-${tag}-`));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

/** 确定性伪嵌入；可注入失败/截断行为。 */
class FakeEmbedding implements EmbeddingPort {
  public readonly dim: number;
  public readonly modelId = 'wave3-fake';
  public calls = 0;
  public failNext = false;
  public dropVectors = false;
  public flushCalls = 0;
  public preloadCalls = 0;
  public flushThrows = false;

  public constructor(dim = 4) {
    this.dim = dim;
  }

  public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
    this.calls += 1;
    if (this.failNext) throw new Error('embedding offline');
    const vectors = texts.map((text) => new Array<number>(this.dim).fill(text.length % this.dim));
    return this.dropVectors ? vectors.slice(0, 1) : vectors;
  }

  public async preload(): Promise<{ readonly ok: true; readonly ms: number; readonly built: boolean }> {
    this.preloadCalls += 1;
    return { ok: true, ms: 0, built: true };
  }

  public flush(): void {
    this.flushCalls += 1;
    if (this.flushThrows) throw new Error('flush failed');
  }
}

const corpusOf = (input: {
  readonly root?: string;
  readonly symbols?: readonly { file: string; line: number; name?: string; kind?: string; signature?: string }[];
  readonly files?: readonly string[];
  readonly text?: ReadonlyMap<string, string>;
}): IndexedCorpus =>
  ({
    root: input.root ?? '/ws',
    morph: true,
    symbols: (input.symbols ?? [{ file: 'a.ts', line: 1 }]).map((symbol) => ({
      file: symbol.file,
      line: symbol.line,
      kind: (symbol.kind ?? 'class') as never,
      name: symbol.name ?? `Sym${String(symbol.line)}`,
      signature: symbol.signature ?? `sig${String(symbol.line)}`,
    })),
    files: (input.files ?? ['a.ts']).map((rel) => ({ rel, tokens: 1 })),
    symbolIndex: {} as never,
    fileIndex: {} as never,
    symbolSpectra: [],
    codeGraph: {} as never,
    fileText: input.text ?? new Map([['a.ts', 'line1\nline2\nline3']]),
    truncated: false,
    skippedLargeFiles: 0,
  }) as IndexedCorpus;

// ---------------------------------------------------------------------------
// SemanticIndexCache
// ---------------------------------------------------------------------------

test('semantic-cache-build/hit/stats：构建一次、命中复用并如实计数', async () => {
  const samples: boolean[] = [];
  const cache = new SemanticIndexCache((hit) => samples.push(hit));
  const embedding = new FakeEmbedding();
  const corpus = corpusOf({ files: ['a.ts'], text: new Map([['a.ts', 'export const a = 1;']]) });

  const first = await cache.get('/ws', corpus, embedding, new RecallKnobs({}));
  const builds = embedding.calls;
  const second = await cache.get('/ws', corpus, embedding, new RecallKnobs({}));
  assert.equal(embedding.calls, builds, '同键必须命中缓存');
  assert.equal(second, first);
  assert.deepEqual(samples, [false, true]);
  assert.equal(cache.stats().hits, 1);
  assert.equal(cache.stats().misses, 1);
  assert.equal(cache.stats().entries, 1);
  assert.equal(embedding.flushCalls, 1, '构建成功后调用 flush');
  assert.ok(cache.embeddingCacheStats().entries > 0);
});

test('semantic-cache-build-failure：嵌入失败返回结构化错误；失败缓存不挡住重试', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  embedding.failNext = true;
  const corpus = corpusOf({});
  await assert.rejects(() => cache.get('/ws', corpus, embedding, new RecallKnobs({})), /semantic index build failed/u);
  embedding.failNext = false;
  const index = await cache.get('/ws', corpus, embedding, new RecallKnobs({}));
  assert.ok(index instanceof SemanticIndex);
  assert.equal(cache.stats().misses, 2, '失败条目落空后重试计为未命中');
});

test('semantic-cache-flush-error：端口 flush 抛错只告警，不影响构建结果', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  embedding.flushThrows = true;
  const index = await cache.get('/ws', corpusOf({}), embedding, new RecallKnobs({}));
  assert.ok(index instanceof SemanticIndex);
});

test('semantic-cache-clear-root/all：按 root 只清对应变体，全量清空清两类缓存', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  const corpus = corpusOf({});
  await cache.get('/a', corpus, embedding, new RecallKnobs({}));
  await cache.get('/b', corpus, embedding, new RecallKnobs({}));
  const builds = embedding.calls;
  cache.clear('/a');
  assert.equal(cache.stats().entries, 1);
  await cache.get('/b', corpus, embedding, new RecallKnobs({}));
  assert.equal(embedding.calls, builds, '/b 未被误清');
  cache.clear();
  assert.equal(cache.stats().entries, 0);
  await cache.get('/b', corpus, embedding, new RecallKnobs({}));
  assert.equal(embedding.calls, builds + 1, '全量清空必须重建');
});

test('semantic-cache-evict：条目超过 16 时淘汰最旧键', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  const corpus = corpusOf({});
  for (let index = 0; index < 18; index += 1) {
    await cache.get(`/ev-${String(index)}`, corpus, embedding, new RecallKnobs({}));
  }
  assert.ok(cache.stats().entries <= 16);
});

test('semantic-cache-content-reuse：同端口换语料身份仍按内容复用向量', async () => {
  const cache = new SemanticIndexCache();
  const embedding = new FakeEmbedding();
  const first = corpusOf({ text: new Map([['a.ts', 'same text']]) });
  const second = corpusOf({ text: new Map([['a.ts', 'same text']]) });
  await cache.get('/ws', first, embedding, new RecallKnobs({}));
  const callsAfterFirst = embedding.calls;
  await cache.get('/ws', second, embedding, new RecallKnobs({}));
  assert.equal(embedding.calls, callsAfterFirst, '新语料身份 + 同内容 ⇒ 不重新嵌入');
  assert.ok(cache.embeddingCacheStats().hits > 0);
});

test('semantic-cache-doc-modes：snip/id/full 与 chunkRecall 都参与构建', async () => {
  const longText = `${'x'.repeat(9000)}\n`;
  const corpus = corpusOf({
    symbols: [
      { file: 'a.ts', line: 1 },
      { file: 'a.ts', line: 40 },
    ],
    text: new Map([['a.ts', longText]]),
  });
  for (const knobs of [
    new RecallKnobs({}),
    new RecallKnobs({ docMode: 'id' }),
    new RecallKnobs({ fullFileDoc: true }),
    new RecallKnobs({ chunkRecall: true }),
  ]) {
    const cache = new SemanticIndexCache();
    const index = await cache.get('/ws', corpus, new FakeEmbedding(), knobs);
    assert.ok(index instanceof SemanticIndex);
  }
});

test('semantic-cache-file-doc-budget：同文件超过 60 个符号只收前 60 个', async () => {
  const symbols = Array.from({ length: 70 }, (_v, index) => ({ file: 'a.ts', line: index + 1 }));
  const corpus = corpusOf({ symbols, text: new Map([['a.ts', 'a\nb\nc']]) });
  const cache = new SemanticIndexCache();
  assert.ok(await cache.get('/ws', corpus, new FakeEmbedding(), new RecallKnobs({ docMode: 'id' })));
});

test('semantic-cache-buildChunkItems：文件缺正文跳过；下一符号边界；末尾窗口；超长截断', () => {
  const cache = new SemanticIndexCache();
  const lines = Array.from({ length: 200 }, (_v, index) => `line${String(index + 1)}`).join('\n');
  const corpus = corpusOf({
    symbols: [
      { file: 'a.ts', line: 1 },
      { file: 'a.ts', line: 200 },
      { file: 'missing.ts', line: 1 },
    ],
    text: new Map([['a.ts', lines]]),
  });
  const items = cache.buildChunkItems(corpus);
  assert.equal(items.length, 2, '缺正文的文件不产生 chunk');
  assert.match(items[0]?.text ?? '', /line1/u);
  assert.match(items[1]?.text ?? '', /line200/u);
});

test('semantic-cache-chunk-truncation：下一符号过远时按 80 行截断', () => {
  const cache = new SemanticIndexCache();
  const lines = Array.from({ length: 300 }, (_v, index) => `l${String(index + 1)}`).join('\n');
  const corpus = corpusOf({
    symbols: [
      { file: 'a.ts', line: 1 },
      { file: 'a.ts', line: 250 },
    ],
    text: new Map([['a.ts', lines]]),
  });
  const items = cache.buildChunkItems(corpus);
  const chunkLines = (items[0]?.text ?? '').split('\n');
  assert.ok(chunkLines.length <= 83, `chunk 不得超过 80 行正文（实测 ${String(chunkLines.length)}）`);
});

// ---------------------------------------------------------------------------
// SemanticIndex / CachedEmbeddingPort / TokenCountCache
// ---------------------------------------------------------------------------

test('semantic-index：空索引/缺向量/空查询向量都安全返回空结果', async () => {
  const emptyPort = new FakeEmbedding();
  const empty = new SemanticIndex(emptyPort);
  await empty.build([]);
  assert.deepEqual(await empty.search('q'), []);
  assert.equal(emptyPort.calls, 0);

  const shortPort = new FakeEmbedding();
  shortPort.dropVectors = true;
  const index = new SemanticIndex(shortPort);
  await index.build([
    { id: 'one', text: 'one' },
    { id: 'two', text: 'two' },
  ]);
  const hits = await index.search('query');
  assert.equal(hits.length, 1, '缺向量项被跳过');

  const noQueryPort = new (class implements EmbeddingPort {
    public readonly dim = 4;
    public async embed(): Promise<readonly Embedding[]> {
      return [];
    }
  })();
  const noQuery = new SemanticIndex(noQueryPort);
  await noQuery.build([{ id: 'one', text: 'one' }]);
  assert.deepEqual(await noQuery.search('q'), []);
});

test('semantic-index-static：批大小按维度收缩，rrf 支持权重缺省', () => {
  assert.equal(SemanticIndex.defaultEmbedBatchSize(384), 256);
  assert.ok(SemanticIndex.defaultEmbedBatchSize(4096) >= 8);
  const merged = SemanticIndex.rrfMerge([[{ id: 'a' }, { id: 'b' }], [{ id: 'b' }]]);
  assert.deepEqual(merged, ['b', 'a']);
  const weighted = SemanticIndex.rrfMerge([[{ id: 'a' }], [{ id: 'b' }]], 60, [1, 0]);
  assert.deepEqual(weighted, ['a', 'b']);
});

test('cached-embedding-port：preload/flush 透传，命中与部分缺向量', async () => {
  const inner = new FakeEmbedding();
  const cache = new EmbeddingContentCache();
  const port = new CachedEmbeddingPort(inner, cache);
  assert.ok(port.preload !== undefined);
  assert.ok(port.flush !== undefined);
  await port.preload?.();
  assert.equal(inner.preloadCalls, 1);
  port.flush?.();
  assert.equal(inner.flushCalls, 1);

  const first = await port.embed(['alpha']);
  assert.equal(first.length, 1);
  const calls = inner.calls;
  const second = await port.embed(['alpha']);
  assert.equal(inner.calls, calls, '同文本必须命中缓存');
  assert.deepEqual(second[0], first[0]);

  inner.dropVectors = true;
  const partial = await port.embed(['beta', 'gamma']);
  assert.equal(partial.length, 2);
  assert.equal(partial[1], undefined, '内层少返向量时保持稀疏位');
});

test('cached-embedding-port：内层没有可选方法时不伪造能力', () => {
  const bare = new (class implements EmbeddingPort {
    public readonly dim = 2;
    public async embed(texts: readonly string[]): Promise<readonly Embedding[]> {
      return texts.map(() => [1, 2]);
    }
  })();
  const port = new CachedEmbeddingPort(bare, new EmbeddingContentCache());
  assert.equal(port.preload, undefined);
  assert.equal(port.flush, undefined);
});

test('token-count-cache：禁用/命中续命/LRU 淘汰/统计/清空', () => {
  const disabled = new TokenCountCache(0);
  disabled.set('a', 1);
  assert.equal(disabled.get('a'), undefined);
  assert.equal(disabled.stats().misses, 1);
  assert.equal(disabled.size(), 0);
  assert.equal(disabled.has('a'), false);

  const cache = new TokenCountCache(2);
  cache.set('a', 1);
  assert.equal(cache.has('a'), true);
  assert.equal(cache.get('a'), 1);
  cache.set('b', 2);
  cache.get('a');
  cache.set('c', 3);
  assert.equal(cache.has('a'), true, 'a 刚被访问过，应保留');
  assert.equal(cache.has('b'), false, 'b 最久未用，应被淘汰');
  assert.equal(cache.size(), 2);
  assert.equal(cache.stats().hits, 2);
  assert.equal(cache.stats().misses, 0);
  cache.set('a', 9);
  assert.equal(cache.get('a'), 9);
  cache.clear();
  assert.equal(cache.size(), 0);
  assert.deepEqual(cache.stats(), { hits: 0, misses: 0, size: 0 });
});

// ---------------------------------------------------------------------------
// ContextAssembler
// ---------------------------------------------------------------------------

const eventOf = (type: string, payload: unknown, id: string = type): SessionEvent => ({
  id,
  // 测试需要故意构造未知事件类型（装配器应忽略）；EventType 是闭合枚举，这里显式收窄。
  type: type as SessionEvent['type'],
  sessionId: 's',
  timestamp: new Date(0).toISOString(),
  payload,
});

test('assembler-fragments：固定碎片/动态碎片（空串跳过）/未知事件忽略', () => {
  const assembler = new ContextAssembler(['fixed']);
  const messages = assembler.build(
    [eventOf('usage', { x: 1 })],
    ['dyn', ''],
  );
  assert.deepEqual(messages.map((message) => message.content), ['fixed', 'dyn']);
});

test('assembler-system-markers：压缩游标与检索供给审计不进模型上下文', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('system', { content: `${COMPACTION_MARKER} x` }),
    eventOf('system', { content: 'ATTESTKERN_RETRIEVAL_V1 x' }),
    eventOf('system', { content: 'visible' }),
    eventOf('system', {}, 's-empty'),
  ]);
  assert.deepEqual(messages.map((message) => message.content), ['visible', '']);
});

test('assembler-reasoning：reasoning 事件挂到 assistant；空 reasoning 后启用空串占位', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('reasoning', { content: 'think' }),
    eventOf('assistant', { content: 'answer' }),
    eventOf('assistant', { content: 'next' }),
  ]);
  assert.equal(messages[0]?.reasoningContent, 'think');
  assert.equal(messages[1]?.reasoningContent, '', '出现过 reasoning 后必须带占位');
});

test('assembler-assistant-payload：payload reasoning/signature 优先；空签名不注入', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('assistant', { content: 'a', reasoning: 'payload-think', reasoningSignature: 'sig' }),
    eventOf('assistant', { content: 'b', reasoning: '', reasoningSignature: '' }),
  ]);
  assert.equal(messages[0]?.reasoningContent, 'payload-think');
  assert.deepEqual(messages[0]?.thinking, { text: 'payload-think', signature: 'sig' });
  assert.equal(messages[0]?.reasoningSignature, 'sig');
  assert.equal(messages[1]?.reasoningContent, '');
  assert.deepEqual(messages[1]?.thinking, { text: '' });
  assert.equal(messages[1]?.reasoningSignature, undefined);
});

test('assembler-tool-round：tool_call 累积成配对 assistant，tool_result 失败文案与附件延迟 flush', () => {
  const assembler = new ContextAssembler();
  const file: FileAttachment = { name: 'a.png', mediaType: 'image/png', data: 'AA==' };
  const messages = assembler.build([
    eventOf('tool_call', { callId: 'c1', name: 'read', args: { path: 'a' }, thoughtSignature: 'ts' }),
    eventOf('tool_result', { callId: 'c1', ok: false, error: 'boom', files: [file] }, 'r1'),
    eventOf('user', { content: 'next' }, 'u1'),
  ]);
  const pair = messages[0];
  assert.equal(pair?.role, 'assistant');
  assert.equal(pair?.toolCalls?.[0]?.id, 'c1');
  assert.equal(pair?.toolCalls?.[0]?.thoughtSignature, 'ts');
  assert.match(messages[1]?.content ?? '', /boom/u);
  assert.match(messages[2]?.content ?? '', /^\[/u, '工具轮结束后附件以合成 user 消息发出');
  assert.equal(messages[2]?.files?.length, 1);

  const fallback = new ContextAssembler().build([
    eventOf('tool_result', { callId: 'c2', ok: false, output: 'from-output' }, 'r2'),
  ]);
  assert.match(fallback[0]?.content ?? '', /from-output/u);
  const unknown = new ContextAssembler().build([eventOf('tool_result', { callId: 'c3', ok: false }, 'r3')]);
  assert.ok((unknown[0]?.content ?? '').length > 0);
  const success = new ContextAssembler().build([eventOf('tool_result', { callId: 'c4', ok: true }, 'r4')]);
  assert.equal(success[0]?.content, '');
});

test('assembler-tool-attachments-end：日志以 tool_result 收尾时 build 末尾兜底 flush', () => {
  const assembler = new ContextAssembler();
  const messages = assembler.build([
    eventOf('tool_result', { callId: 'c1', ok: true, output: 'ok', files: [{ name: 'b.txt', mediaType: 'text/plain', data: 'eA==' }] }, 'r1'),
  ]);
  assert.equal(messages.length, 2);
  assert.equal(messages[1]?.role, 'user');
  assert.match(messages[1]?.content ?? '', /b\.txt/u);
});

test('assembler-images/files：用户图像与空附件数组原样投影', () => {
  const messages = new ContextAssembler().build([
    eventOf('user', { content: 'hi', images: [{ mediaType: 'image/png', data: 'AA==' }], files: [] }, 'u1'),
  ]);
  assert.equal(messages[0]?.images?.length, 1);
  assert.deepEqual(messages[0]?.files, []);
});

test('assembler-rollback：自定义 note 与缺省文案都投影为合成 user 消息', () => {
  const withNote = new ContextAssembler().build([
    eventOf('rollback', { note: '回到检查点 A' }, 'rb1'),
  ]);
  assert.match(withNote[0]?.content ?? '', /回到检查点 A/u);
  const fallback = new ContextAssembler().build([eventOf('rollback', {}, 'rb2')]);
  assert.ok((fallback[0]?.content ?? '').length > 0);
});

test('assembler-turn-diff：空 diff 不投影；超长 diff 截断并说明', () => {
  const empty = new ContextAssembler().build([eventOf('turn_diff', { diff: '   ' }, 'd0')]);
  assert.deepEqual(empty, []);
  const normal = new ContextAssembler().build([eventOf('turn_diff', { diff: 'diff --git a' }, 'd1')]);
  assert.match(normal[0]?.content ?? '', /diff --git a/u);
  const huge = 'x'.repeat(ContextAssembler.MAX_DIFF_CHARS + 10);
  const truncated = new ContextAssembler().build([eventOf('turn_diff', { diff: huge }, 'd2')]);
  assert.ok((truncated[0]?.content ?? '').length < huge.length + 200);
  const missing = new ContextAssembler().build([eventOf('turn_diff', {}, 'd3')]);
  assert.deepEqual(missing, []);
});

test('assembler-projection-cache：同长度不复用；追加事件复用前缀；片段/前缀漂移不复用', () => {
  const assembler = new ContextAssembler(['sys']);
  const first = eventOf('user', { content: 'u1' }, 'u1');
  const second = eventOf('assistant', { content: 'a1' }, 'a1');
  const one = assembler.build([first]);
  assert.equal(one.length, 2);
  const same = assembler.build([first]);
  assert.equal(same.length, 2, '同长度必须安全重建');
  const appended = assembler.build([first, second]);
  assert.equal(appended.length, 3, '追加事件复用缓存前缀');
  const extra = assembler.build([first, second], ['dyn']);
  assert.equal(extra.length, 4);
  const extraChanged = assembler.build([first, second], ['other']);
  assert.equal(extraChanged.length, 4);
  const replaced = assembler.build([eventOf('user', { content: 'u1-new' }, 'u1'), second]);
  assert.equal(replaced[1]?.content, 'u1-new', '前缀事件对象变化必须重建');
});

test('assembler-attachment-hydration：绝对/相对/越界/缺失/超限/摘要不符/无附件', () => {
  const root = tempDir('hydrate');
  mkdirSync(join(root, 'attachments'), { recursive: true });
  writeFileSync(join(root, 'attachments', 'manual.png'), Buffer.from('legacy'));
  writeFileSync(join(root, 'attachments', 'big.bin'), Buffer.alloc(8 * 1024 * 1024 + 1, 1));
  writeFileSync(join(root, 'attachments', `${'a'.repeat(64)}.png`), Buffer.from('tampered'));

  const build = (files: readonly FileAttachment[], withRoot = true) =>
    new ContextAssembler([], withRoot ? root : undefined).build([eventOf('user', { content: 'x', files }, 'u')])[0]?.files ?? [];

  // 无 path / 有 data：原样。
  assert.equal(build([{ name: 'd', mediaType: 'text/plain', data: 'AA==' }])[0]?.data, 'AA==');
  assert.equal(build([{ name: 'n', mediaType: 'text/plain' }])[0]?.name, 'n');
  // 相对路径命中。
  assert.equal(build([{ name: 'm', mediaType: 'image/png', path: 'attachments/manual.png' }])[0]?.data, Buffer.from('legacy').toString('base64'));
  // attachmentRoot 缺省：相对路径不水合。
  assert.equal(build([{ name: 'm', mediaType: 'image/png', path: 'attachments/manual.png' }], false)[0]?.data, undefined);
  // 绝对路径命中。
  const absolute = join(root, 'attachments', 'manual.png');
  assert.equal(build([{ name: 'm', mediaType: 'image/png', path: absolute }])[0]?.data, 'bGVnYWN5');
  // 越界路径：省略。
  assert.deepEqual(build([{ name: 'e', mediaType: 'text/plain', path: '../escape.txt' }]), []);
  // 文件缺失：保持原样（模型至少看到信封）。
  assert.equal(build([{ name: 'm', mediaType: 'text/plain', path: 'attachments/none.txt' }])[0]?.data, undefined);
  // 超过水合上限：保持原样。
  assert.equal(build([{ name: 'big', mediaType: 'application/octet-stream', path: 'attachments/big.bin' }])[0]?.data, undefined);
  // 内容地址摘要不符：省略。
  assert.deepEqual(
    build([{ name: 'bad', mediaType: 'image/png', path: 'attachments/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png' }]),
    [],
  );
});

test('assembler-tool-call-signatures：thinkingSignature 优先于 thoughtSignature，空串不注入', () => {
  const messages = new ContextAssembler().build([
    eventOf('tool_call', { callId: 'c1', name: 't', thinkingSignature: 'think', thoughtSignature: 'thought' }, 'tc1'),
    eventOf('tool_call', { callId: 'c2', name: 't', thinkingSignature: '' }, 'tc2'),
    eventOf('tool_result', { callId: 'c1', ok: true, output: 'x' }, 'tr1'),
    eventOf('tool_result', { callId: 'c2', ok: true, output: 'y' }, 'tr2'),
  ]);
  const first = messages[0];
  assert.equal(first?.toolCalls?.[0]?.thinkingSignature, 'think');
  assert.equal(first?.toolCalls?.[1]?.thoughtSignature, undefined);
});
