/**
 * 查询改写判据（M66）：模型适配器（成功/空结果/异常三态 fail-closed 回退）、配置校验、
 * 供给集成（改写查询生效 + 审计 rewritten 标记）、评测面（scoreInjection 改写器参数）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RetrievalHit } from '../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { FileConfig } from '../../src/kernel/config/configFile.ts';
import type { ModelPort } from '../../src/index.ts';
import { ModelQueryRewriter } from '../../src/kernel/context/modelQueryRewriter.ts';
import { RetrievalContextSupply } from '../../src/kernel/context/retrievalContextSupply.ts';
import type { RetrievalSupplyReport } from '../../src/contracts/ports/context/retrievalContextSupplyFactoryPort/retrievalSupplyReport.ts';
import { RetrievalContextConfigValidator } from '../../src/kernel/config/retrievalContextConfigValidator.ts';
import { TaskQueryDeriver } from '../../src/foundation/taskQueryDeriver.ts';
import { LongMemEval } from '../../src/kernel/eval/longMemEval.ts';
import type { SessionEvent } from '../../src/index.ts';

/** 本文件专用 BM25 替身（词项过滤，语义同 bm25MemoryIndex 的子集口径）。 */
class Bm25Stub implements RetrievalPort {
  public readonly name = 'bm25-stub';
  private readonly docs: { id: string; text: string }[] = [];
  public index(doc: { id: string; text: string }): void {
    this.docs.push({ id: doc.id, text: doc.text });
  }
  public search(query: string): { doc: { id: string; sessionId: string; seq: number; role: 'user'; text: string; ts: string }; score: number }[] {
    return this.docs
      .filter((d) => query.split(/\s+/u).some((term) => d.text.includes(term)))
      .map((d) => ({
        doc: { id: d.id, sessionId: 'c1', seq: 0, role: 'user' as const, text: d.text, ts: '2026-11-14T00:00:00.000Z' },
        score: 1,
      }));
  }
}

const userEvent = (content: string): SessionEvent =>
  ({
    id: `e-${content.slice(0, 4)}`,
    ts: '2026-11-14T00:00:00.000Z',
    type: 'user',
    payload: { content },
  }) as unknown as SessionEvent;

const hit = (id: string, score: number, text: string): RetrievalHit => ({
  doc: { id, sessionId: 'sess', seq: 1, role: 'user', text, ts: '2026-11-14T00:00:00.000Z' },
  score,
});

const fakeRetrieval = (hits: readonly RetrievalHit[]): RetrievalPort =>
  ({
    name: 'fake',
    index: () => {},
    search: (query: string, limit: number) => {
      void limit;
      return hits.filter((h) => query.split(/\s+/u).some((term) => h.doc.text.includes(term)));
    },
  }) as unknown as RetrievalPort;

/** 可编程模型替身（生成失败/空文本/正常三态）。 */
const fakeModel = (behavior: 'ok' | 'empty' | 'throw'): ModelPort =>
  ({
    name: 'fake-model',
    generate: async () => {
      if (behavior === 'throw') throw new Error('model down');
      return { text: behavior === 'empty' ? '  ' : '修好 build.ts 里的编译错误' };
    },
  }) as unknown as ModelPort;

test('m66-query-rewriting: 模型适配器三态——成功改写 / 空结果回退 / 异常回退（fail-closed）', async () => {
  const events = [userEvent('刚才那个文件有问题'), userEvent('修好它')];
  const ok = await new ModelQueryRewriter(fakeModel('ok')).rewrite({ query: '修好它', events });
  assert.equal(ok.source, 'model');
  assert.equal(ok.query, '修好 build.ts 里的编译错误');
  for (const behavior of ['empty', 'throw'] as const) {
    const result = await new ModelQueryRewriter(fakeModel(behavior)).rewrite({ query: '修好它', events });
    assert.deepEqual(result, { query: '修好它', source: 'skipped' });
  }
  // prompt 口径：上文 = 派生器同源（≤3 条 user 拼接），当前查询在尾。
  assert.equal(TaskQueryDeriver.derive(events), '刚才那个文件有问题\n修好它');
});

test('m66-query-rewriting: 配置校验——rewriter 枚举拒绝非法值，resolve 白名单回落 off', () => {
  const asFile = (section: unknown): FileConfig => ({ retrievalContext: section }) as unknown as FileConfig;
  assert.match(
    RetrievalContextConfigValidator.validate(asFile({ mode: 'bm25', rewriter: 'rule' })) ?? '',
    /retrievalContext\.rewriter/,
  );
  assert.equal(RetrievalContextConfigValidator.validate(asFile({ rewriter: 'model' })), undefined);
  assert.equal(
    RetrievalContextConfigValidator.resolve({ mode: 'bm25', rewriter: 'bogus' as 'model' }).rewriter,
    'off',
  );
});

test('m66-query-rewriting: 供给集成——改写查询生效检索，审计 rewritten 标记如实', async () => {
  const hits = [hit('d1', 1.0, 'build.ts 编译错误')];
  let report: RetrievalSupplyReport | undefined;
  const supply = new RetrievalContextSupply({
    retrieval: fakeRetrieval(hits),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'model', rerank: 'off' },
    estimatorOf: (text) => Math.ceil(text.length / 4),
    rewriter: new ModelQueryRewriter(fakeModel('ok')),
    audit: (r) => (report = r),
  });
  // 原查询「修好它」检索不到（词不命中），改写后的查询命中 d1——改写生效的直接证据。
  const snippets = await supply.supply({ events: [userEvent('刚才那个文件有问题'), userEvent('修好它')] });
  assert.deepEqual(snippets.map((s) => s.sourceDocId), ['d1']);
  assert.equal(report?.rewritten, true);
  // 无改写器：同输入不命中（fail-closed 基线对照）。
  const plain = new RetrievalContextSupply({
    retrieval: fakeRetrieval(hits),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'off' },
    estimatorOf: (text) => Math.ceil(text.length / 4),
  });
  assert.equal((await plain.supply({ events: [userEvent('刚才那个文件有问题'), userEvent('修好它')] })).length, 0);
});

test('m66-query-rewriting: 评测面——scoreInjection 接受改写器（对照基线机制在位）', async () => {
  const cases = [
    {
      id: 'c1',
      question: '修好它',
      answer: 'build.ts 编译错误',
      facts: [{ text: 'build.ts 编译错误' }],
    },
  ];
  const report = await LongMemEval.scoreInjection(
    cases,
    () => new Bm25Stub(),
    4,
    4000,
    undefined,
    new ModelQueryRewriter(fakeModel('ok')),
  );
  assert.equal(report.hits, 1); // 改写后召回命中（对照：无改写器时不命中）
});
