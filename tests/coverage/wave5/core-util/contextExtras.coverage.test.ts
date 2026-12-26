/**
 * 覆盖补测（context 组）：`repoMapInjector` / `contextBreakdownEstimator` /
 * `compactionComposer` / `compactionStateCodec` / `compactionToolLedger` / `canonical` /
 * `semanticIndex` / `retrievalContextSupply` / `contextShapers`。
 *
 * 只补各文件在 `.tmp/cov-rows5.csv` 里列出的未覆盖分支（降档/回退、整形与丢弃、
 * 游标编解码的损坏面、台账聚合、易变片段擦除、批大小解析、供给失败回退、剪枝层），
 * 不重复既有用例已覆盖的主路径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { EmbeddingPort } from '../../../../src/contracts/ports/model/embedding/embeddingPort.ts';
import { Canonical } from '../../../../src/foundation/canonical.ts';
import { CompactionComposer } from '../../../../src/kernel/context/compaction/compactionComposer.ts';
import { CompactionStateCodec } from '../../../../src/kernel/context/compaction/compactionStateCodec.ts';
import { CompactionToolLedger } from '../../../../src/kernel/context/compaction/compactionToolLedger.ts';
import { ContextBreakdownEstimator } from '../../../../src/kernel/core/turn/contextBreakdownEstimator.ts';
import { ContextShapers } from '../../../../src/kernel/context/contextShapers.ts';
import { RepoMapInjector } from '../../../../src/kernel/context/repoMapInjector.ts';
import { RetrievalContextSupply } from '../../../../src/kernel/context/retrievalContextSupply.ts';
import { SemanticIndex } from '../../../../src/kernel/context/semanticIndex.ts';
import { TokenEstimator } from '../../../../src/foundation/tokenEstimator.ts';
import { RepoMapInjectorFactory } from '../../../../src/kernel/composition/repoMapInjectorFactory.ts';
import { HarnessTexts } from '../../../../src/kernel/core/harnessTexts/harnessTexts.ts';

/** 造一条 user 事件。 */
const userEventOf = (text: string): SessionEvent => ({
  id: `e-${text.length}`,
  type: 'user',
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { content: text },
});

/** repo-map 引擎桩：按调用形态返回可识别文本。 */
const engineOf = (
  hybrid: 'ok' | 'throw' = 'ok',
): {
  getRepoMapContext: (root: string, query: string, options?: unknown) => Promise<string>;
  getHybridRepoMapContext: (root: string, query: string, embedding: unknown) => Promise<string>;
} => ({
  getRepoMapContext: async (_root, query, options) => (options === undefined ? `plain:${query}` : `degraded:${query}`),
  getHybridRepoMapContext: async (_root, query) => {
    if (hybrid === 'throw') throw new Error('混合检索挂了');
    return `hybrid:${query}`;
  },
});

test('repoMapInjector：未配置工作区 / 关闭 / 空查询 / 纯视觉任务 ⇒ null', async () => {
  const noRoot = new RepoMapInjector({ engine: engineOf() as never });
  assert.equal(await noRoot.build([userEventOf('改代码')]), null);

  const disabled = new RepoMapInjector({ workspaceRoot: 'C:\\ws', enabled: false, engine: engineOf() as never });
  assert.equal(await disabled.build([userEventOf('改代码')]), null);

  const enabled = new RepoMapInjector({ workspaceRoot: 'C:\\ws', engine: engineOf() as never });
  assert.equal(await enabled.build([]), null, '无查询文本不构建');
  assert.equal(await enabled.build([userEventOf('画一张海报')]), null, '纯视觉任务不注入代码大纲');
});

test('repoMapInjector：视觉 + 任一种代码信号 ⇒ 构建；三种代码信号都能识别', async () => {
  const injector = new RepoMapInjector({ workspaceRoot: 'C:\\ws', engine: engineOf() as never });
  for (const query of [
    '画海报，然后写代码',
    '画海报并看下 src/a.ts',
    '画海报并读 /tmp/x',
  ]) {
    assert.equal(await injector.build([userEventOf(query)]), `plain:${query}`, query);
  }
});

test('repoMapInjector：shouldBuild 的排除词与 deriveQueryText 口径', () => {
  assert.equal(RepoMapInjector.shouldBuild('帮我画一张海报'), false);
  assert.equal(RepoMapInjector.shouldBuild('不需要测试，画个 logo'), false);
  assert.equal(RepoMapInjector.shouldBuild('画个 logo 但要测试'), true);
  assert.equal(RepoMapInjector.deriveQueryText([userEventOf('甲'), userEventOf('乙')]).includes('甲'), true);
});

test('repoMapInjector：预算降档走纯 BM25 + 收缩档位；embedding 有/无/异常三条路', async () => {
  const degraded = new RepoMapInjector({
    workspaceRoot: 'C:\\ws',
    engine: engineOf() as never,
    budgetDegrade: { shouldDegrade: true },
  });
  assert.equal(await degraded.build([userEventOf('改代码')]), 'degraded:改代码');

  const hybrid = new RepoMapInjector({
    workspaceRoot: 'C:\\ws',
    engine: engineOf() as never,
    embedding: { dim: 2, embed: async () => [] },
  });
  assert.equal(await hybrid.build([userEventOf('改代码')]), 'hybrid:改代码');

  const fallback = new RepoMapInjector({
    workspaceRoot: 'C:\\ws',
    engine: engineOf('throw') as never,
    embedding: { dim: 2, embed: async () => [] },
  });
  assert.equal(await fallback.build([userEventOf('改代码')]), 'plain:改代码', '混合异常回落纯 BM25');

  const plain = new RepoMapInjector({ workspaceRoot: 'C:\\ws', engine: engineOf() as never });
  assert.equal(await plain.build([userEventOf('改代码')]), 'plain:改代码');

  assert.equal(await injectorWithQuery(), 'plain:预派生查询', '预派生查询直传不重扫事件');
});

/** 预派生查询直传。 */
const injectorWithQuery = (): Promise<string | null> =>
  new RepoMapInjector({ workspaceRoot: 'C:\\ws', engine: engineOf() as never }).build([], '预派生查询');

test('contextBreakdownEstimator：estimate 分类（基础片段 / 技能 / MCP 工具）与 snapshot 往返', () => {
  const estimator = new ContextBreakdownEstimator();
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令' },
    { role: 'system', content: `# 技能：probe` },
    { role: 'system', content: '其它系统文本' },
    { role: 'user', content: '问一句' },
  ];
  const tools = [
    { name: 'mcp__fs__read', description: 'mcp 工具', parameters: {} },
    { name: 'read_file', description: '内置工具', parameters: {} },
  ] as never;
  const breakdown = estimator.estimate({ messages, tools, baseFragmentCount: 1, windowTokens: 100_000 });
  assert.equal(breakdown.mcpToolCount, 1);
  assert.equal(breakdown.systemToolCount, 1);
  const rows = new Map(breakdown.rows.map((row) => [row.key, row.tokens]));
  assert.ok((rows.get('skills') ?? 0) > 0);
  assert.ok((rows.get('other') ?? 0) > 0);
  assert.ok((rows.get('systemTools') ?? 0) > 0);
  assert.ok((rows.get('mcpTools') ?? 0) > 0);

  const snapshot = estimator.snapshotOf(breakdown);
  const rebuilt = estimator.breakdownOf(snapshot);
  assert.equal(rebuilt.usedTokens, breakdown.usedTokens);
  assert.equal(rebuilt.percent, breakdown.percent);
  assert.deepEqual(
    rebuilt.rows.map((row) => row.tokens),
    breakdown.rows.map((row) => row.tokens),
  );
});

test('compactionComposer：尾部超预算 ⇒ 先整轮丢弃、再整形、再丢弃', () => {
  const estimator = new TokenEstimator();
  const pinned: readonly ModelMessage[] = [{ role: 'system', content: '常驻指令' }];
  const tail: readonly ModelMessage[] = [
    { role: 'user', content: 'U'.repeat(4_000) },
    { role: 'assistant', content: 'A'.repeat(8_000) },
    { role: 'user', content: '最新一句' },
  ];
  const composed = CompactionComposer.compose('摘要', tail, 1_200, pinned, estimator);
  assert.ok(composed.messages.length >= 2);
  assert.ok(composed.dropped + composed.shaped > 0);
  assert.equal(composed.messages[0]?.role, 'system');
});

test('compactionComposer：内容短但工具入参巨大（estimate > ceiling 而 split 不可用）不整形', () => {
  const estimator = new TokenEstimator();
  const pinned: readonly ModelMessage[] = [{ role: 'system', content: '常驻指令' }];
  const tail: readonly ModelMessage[] = [
    {
      role: 'assistant',
      content: 'ok',
      toolCalls: [{ id: 'big', name: 'write_file', arguments: { path: 'x', body: 'B'.repeat(40_000) } }],
    },
  ];
  const composed = CompactionComposer.compose('摘要', tail, 1_500, pinned, estimator);
  assert.ok(composed.messages.length >= 2);
});

test('compactionComposer：dropOldest 单条体永不丢（预算极紧只留最新事实）', () => {
  const estimator = new TokenEstimator();
  const result = CompactionComposer.dropOldest(
    [{ role: 'system', content: '常驻指令' }, { role: 'user', content: 'U'.repeat(40_000) }],
    1,
    estimator,
  );
  assert.equal(result.dropped, 0);
  assert.equal(result.messages.length, 2);
});

test('compactionStateCodec：游标编解码往返（含审计与信号证据）', () => {
  const state = {
    compactedUpTo: 3,
    headHash: 'abc123',
    summary: '摘要正文',
    audit: { ok: true, missing: [], checked: { editedFiles: 1, commands: 0, openTodos: 2 } },
    signals: { budgetRatio: 1.2, turns: 4, toolResultShare: 0.5, repetitionRate: 0, combinedWouldTrigger: true },
  };
  const encoded = CompactionStateCodec.encode(state);
  const decoded = CompactionStateCodec.decode(encoded);
  assert.equal(decoded?.compactedUpTo, 3);
  assert.equal(decoded?.headHash, 'abc123');
  assert.deepEqual(decoded?.audit, state.audit);
  assert.deepEqual(decoded?.signals, state.signals);
});

test('compactionStateCodec：无换行 / header 不合法 / 空摘要 / 无证据 ⇒ 解码失败或跳过证据', () => {
  assert.equal(CompactionStateCodec.decode('没有换行'), undefined);
  assert.equal(CompactionStateCodec.decode('BAD HEADER\n摘要'), undefined);
  assert.equal(CompactionStateCodec.decode('ATTESTKERN_COMPACTION_V1 upTo=1 hash=ab\n'), undefined);
  const plain = CompactionStateCodec.decode('ATTESTKERN_COMPACTION_V1 upTo=1 hash=ab\n摘要');
  assert.equal(plain?.audit, undefined);
  assert.equal(plain?.signals, undefined);
});

test('compactionStateCodec：损坏证据只丢证据、不丢摘要游标', () => {
  const encodeEvidence = (payload: string): string =>
    `ATTESTKERN_COMPACTION_V1 upTo=1 hash=ab evidence=${Buffer.from(payload, 'utf8').toString('base64url')}\n摘要`;

  // 非 JSON。
  assert.equal(CompactionStateCodec.decode(encodeEvidence('not-json'))?.summary, '摘要');
  // JSON 数组（非对象）。
  assert.equal(CompactionStateCodec.decode(encodeEvidence('[]'))?.audit, undefined);
  // audit 形状坏（ok 非布尔）。
  assert.equal(
    CompactionStateCodec.decode(encodeEvidence(JSON.stringify({ audit: { ok: 'yes' } })))?.audit,
    undefined,
  );
  // audit 形状坏（missing 里混入非字符串 / 缺少计数）⇒ 走大条件里的 return undefined。
  assert.equal(
    CompactionStateCodec.decode(
      encodeEvidence(
        JSON.stringify({ audit: { ok: true, missing: [1], checked: { editedFiles: 0, commands: 0, openTodos: 0 } } }),
      ),
    )?.audit,
    undefined,
  );
  // signals 数字坏。
  assert.equal(
    CompactionStateCodec.decode(
      encodeEvidence(JSON.stringify({ signals: { budgetRatio: 'x', turns: 1, toolResultShare: 0, repetitionRate: 0 } })),
    )?.signals,
    undefined,
  );
  // signals 缺 combinedWouldTrigger。
  assert.equal(
    CompactionStateCodec.decode(
      encodeEvidence(JSON.stringify({ signals: { budgetRatio: 1, turns: 1, toolResultShare: 0, repetitionRate: 0 } })),
    )?.signals,
    undefined,
  );
  // 只有 audit 的合法证据。
  const auditOnly = CompactionStateCodec.decode(
    encodeEvidence(
      JSON.stringify({ audit: { ok: false, missing: ['x'], checked: { editedFiles: 0, commands: 0, openTodos: 0 } } }),
    ),
  );
  assert.equal(auditOnly?.audit?.ok, false);
  // 只有 signals 的合法证据。
  const signalsOnly = CompactionStateCodec.decode(
    encodeEvidence(
      JSON.stringify({ signals: { budgetRatio: 1, turns: 2, toolResultShare: 0, repetitionRate: 0, combinedWouldTrigger: false } }),
    ),
  );
  assert.equal(signalsOnly?.signals?.turns, 2);
});

test('compactionToolLedger：预算过小 / 无工具调用 ⇒ 原样返回；有调用则聚合计数与失败后缀', () => {
  const head: readonly ModelMessage[] = [
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'src/a.ts' } }] },
    { role: 'tool', toolCallId: 'c1', content: 'ok' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c2', name: 'shell', arguments: { command: 'npm test' } }] },
    { role: 'tool', toolCallId: 'c2', content: `${HarnessTexts.compaction('toolFailureMarker')}失败` },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'weird_tool', arguments: { nope: 1 } }] },
    { role: 'tool', toolCallId: 'c3', content: 'ok' },
  ];
  assert.equal(CompactionToolLedger.append('摘要', head, 100), '摘要', '预算过小不加台账');
  assert.equal(CompactionToolLedger.append('摘要', [], 10_000), '摘要', '无工具调用不加台账');

  const withLedger = CompactionToolLedger.append('摘要', head, 10_000);
  assert.match(withLedger, /read_file/u);
  assert.match(withLedger, /npm test/u);
  assert.match(withLedger, /weird_tool/u);

  // 孤儿 tool 消息（没有配对调用）不进台账。
  const orphan = CompactionToolLedger.append(
    '摘要',
    [
      { role: 'assistant', content: '', toolCalls: [{ id: 'known', name: 'read_file', arguments: { path: 'a.ts' } }] },
      { role: 'tool', toolCallId: 'unknown', content: '孤儿结果' },
      { role: 'tool', toolCallId: 'known', content: '正常结果' },
    ],
    10_000,
  );
  assert.match(orphan, /a\.ts/u);
  assert.doesNotMatch(orphan, /孤儿结果/u);
});

test('canonical：scrubVolatile 擦除时间戳 / UUID / 临时路径 / pid', () => {
  const scrubbed = Canonical.scrubVolatile(
    '2026-12-06T11:00:00.123Z 0f8fad5b-d9cb-469f-a165-70867728950e /tmp/abc pid=4242',
  );
  assert.match(scrubbed, /<TS>/u);
  assert.match(scrubbed, /<UUID>/u);
  assert.match(scrubbed, /<TMP>/u);
  assert.match(scrubbed, /pid=<PID>/u);
});

test('semanticIndex：空索引查询为空；查询向量缺失返回空；批大小 env 优先且非法回落', async () => {
  const port: EmbeddingPort = {
    dim: 384,
    embed: async (texts: readonly string[], options: { readonly role: string }) =>
      options.role === 'query' ? [] : texts.map(() => [1, 0]),
  } as unknown as EmbeddingPort;
  const index = new SemanticIndex(port);
  assert.deepEqual(await index.search('q'), []);
  await index.build([{ id: 'a', text: '甲' }]);
  assert.deepEqual(await index.search('q'), [], '查询向量缺失 ⇒ 空召回');

  assert.equal(SemanticIndex.defaultEmbedBatchSize(384), 256);
  assert.equal(SemanticIndex.defaultEmbedBatchSize(100_000), 8);
  for (const [raw, expected] of [
    [undefined, [7]], ['3.9', [3, 3, 1]], ['bad', [7]], ['   ', [7]], ['0', [7]], ['-2', [7]],
  ] as const) {
    const env: NodeJS.ProcessEnv = { ATTESTKERN_EMBED_BATCH: raw, ATTESTKERN_REPO_MAP_TTL_MS: 'bad' };
    const factory = new RepoMapInjectorFactory(env);
    env.ATTESTKERN_EMBED_BATCH = '1';
    const sizes: number[] = [];
    const injector = factory.create({
      workspaceRoot: 'root',
      embedding: { dim: 384, embed: async (items) => {
        sizes.push(items.length);
        return items.map(() => [1, 0]);
      } },
      engine: {
        invalidate: () => undefined,
        getRepoMapContext: () => null,
        getHybridRepoMapContext: async (_root, _q, embedding, options) => {
          const idx = new SemanticIndex(embedding, options?.embedBatch);
          await idx.build(Array.from({ length: 7 }, (_, i) => ({ id: String(i), text: '甲' })));
          return 'done';
        },
      },
    });
    assert.equal(await injector.build([], '改代码'), 'done');
    assert.deepEqual(sizes, expected);
  }
});

test('retrievalContextSupply：无查询文本直接空；检索抛错 fail-closed 为空', async () => {
  const supply = new RetrievalContextSupply({
    retrieval: { search: () => [] },
    policy: { mode: 'bm25', rewriter: 'off', rerank: 'off', maxSnippets: 2, maxTokens: 32 },
    estimatorOf: (text: string) => text.length,
  } as never);
  assert.deepEqual(await supply.supply({ events: [] } as never), []);

  const failing = new RetrievalContextSupply({
    retrieval: {
      search: () => {
        throw new Error('检索后端挂了');
      },
    },
    policy: { mode: 'bm25', rewriter: 'off', rerank: 'off', maxSnippets: 2, maxTokens: 32 },
    estimatorOf: (text: string) => text.length,
  } as never);
  assert.deepEqual(await failing.supply({ events: [userEventOf('查一下压缩')] } as never), []);
});

test('contextShapers：工具结果条数不超过保留数 ⇒ 不剪枝（只报 0 条）', () => {
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c0', name: 'read_file', arguments: { path: 'f.ts' } }],
    },
    { role: 'tool', toolCallId: 'c0', content: '结果'.repeat(200) },
  ];
  const report = ContextShapers.apply(messages, {
    aggressive: true,
    contextWindowTokens: 10,
    snipAtRatio: 0.01,
    keepRecentToolResults: 6,
  });
  assert.equal(report.report.snippedToolResults, 0);
});

test('contextShapers：aggressive 档剪掉旧工具结果并重新消毒工具轮', () => {
  const messages: ModelMessage[] = [{ role: 'system', content: 'sys' }];
  for (let index = 0; index < 6; index += 1) {
    messages.push({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: `c${String(index)}`, name: 'read_file', arguments: { path: `f${String(index)}.ts` } }],
    });
    messages.push({ role: 'tool', toolCallId: `c${String(index)}`, content: `结果 ${String(index)}`.repeat(50) });
  }
  const report = ContextShapers.apply(messages, {
    aggressive: true,
    contextWindowTokens: 10,
    snipAtRatio: 0.01,
    keepRecentToolResults: 1,
  });
  assert.ok(report.report.snippedToolResults > 0);
  const pending = new Set<string>();
  for (const message of report.messages) {
    if (message.role === 'assistant' && message.toolCalls !== undefined) {
      for (const call of message.toolCalls) pending.add(call.id);
    }
    if (message.role === 'tool') {
      assert.ok(message.toolCallId !== undefined && pending.delete(message.toolCallId), '不得留孤儿 tool 消息');
    }
  }
  assert.equal(pending.size, 0);
});
