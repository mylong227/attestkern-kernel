/**
 * 检索精排判据（M67）：模型精排器三态（重排/不可解析回退/异常回退）、供给集成
 * （重排生效 + 审计 reranked 标记）、降档跳过（M63 阶梯联动）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RetrievalHit } from '../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { BudgetDegradeSignal } from '../../src/contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';
import type { ModelPort } from '../../src/index.ts';
import { ModelReranker } from '../../src/kernel/context/modelReranker.ts';
import { RetrievalContextSupply } from '../../src/kernel/context/retrievalContextSupply.ts';
import type { RetrievalSupplyReport } from '../../src/contracts/ports/context/retrievalContextSupplyFactoryPort/retrievalSupplyReport.ts';
import type { SessionEvent } from '../../src/index.ts';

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
  ({ name: 'fake', index: () => {}, search: () => hits }) as unknown as RetrievalPort;

const estimatorOf = (text: string): number => Math.ceil(text.length / 4);

/** 可编程模型替身：输出 id 序列文本（降序 = 最相关在前）。 */
const fakeModel = (behavior: (() => string) | 'throw'): ModelPort =>
  ({
    name: 'fake-model',
    generate: async () => {
      if (behavior === 'throw') throw new Error('model down');
      return { text: behavior() };
    },
  }) as unknown as ModelPort;

test('m67-cross-encoder-rerank: 序数解析重排——「2 1」把低分但更相关的候选排前', async () => {
  const hits = [hit('d1', 9.0, ' BM25 认为相关但实际偏题的候选'), hit('d2', 5.0, '真正回答查询的候选')];
  const reranker = new ModelReranker(fakeModel(() => '2 1'));
  const ranked = await reranker.rerank({ query: '真正相关的是什么', hits });
  assert.deepEqual(
    ranked.map((h) => h.doc.id),
    ['d2', 'd1'],
  );
});

test('m67-cross-encoder-rerank: fail-closed 三态——不可解析/覆盖不全/异常一律回退原序', async () => {
  const hits = [hit('d1', 9.0, '甲'), hit('d2', 5.0, '乙')];
  const unparsable = new ModelReranker(fakeModel(() => '模型觉得都不错')); // 无编号
  const partial = new ModelReranker(fakeModel(() => '1')); // 覆盖不全（缺 2）
  const throwing = new ModelReranker(fakeModel('throw'));
  for (const reranker of [unparsable, partial, throwing]) {
    assert.deepEqual(
      (await reranker.rerank({ query: 'q', hits })).map((h) => h.doc.id),
      ['d1', 'd2'],
    );
  }
});

test('m67-cross-encoder-rerank: 供给集成——重排生效 + 审计 reranked 标记；单候选恒直通', async () => {
  const hits = [hit('d1', 9.0, '偏题'), hit('d2', 5.0, '切题')];
  let report: RetrievalSupplyReport | undefined;
  const supply = new RetrievalContextSupply({
    retrieval: fakeRetrieval(hits),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'model' },
    estimatorOf,
    reranker: new ModelReranker(fakeModel(() => '2 1')),
    audit: (r) => (report = r),
  });
  const snippets = await supply.supply({ events: [userEvent('任务')] });
  assert.deepEqual(
    snippets.map((s) => s.sourceDocId),
    ['d2', 'd1'],
  );
  assert.equal(report?.reranked, true);
  // 单候选直通（<=1 不调模型）。
  const single = new RetrievalContextSupply({
    retrieval: fakeRetrieval([hit('only', 1.0, '唯一')]),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'model' },
    estimatorOf,
    reranker: new ModelReranker(fakeModel(() => '999')), // 越界输出本应回退；但单候选根本不调模型
    audit: (r) => (report = r),
  });
  const one = await single.supply({ events: [userEvent('任务')] });
  assert.deepEqual(one.map((s) => s.sourceDocId), ['only']);
});

test('m67-cross-encoder-rerank: 降档跳过——budgetDegrade 置位时不调精排（M63 阶梯联动）', async () => {
  const hits = [hit('d1', 9.0, '甲'), hit('d2', 5.0, '乙')];
  let report: RetrievalSupplyReport | undefined;
  const supply = new RetrievalContextSupply({
    retrieval: fakeRetrieval(hits),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'model' },
    estimatorOf,
    budgetDegrade: { shouldDegrade: true } as BudgetDegradeSignal,
    reranker: new ModelReranker(fakeModel(() => '2 1')), // 若被调用会重排——降档必须跳过
    audit: (r) => (report = r),
  });
  const snippets = await supply.supply({ events: [userEvent('任务')] });
  assert.deepEqual(
    snippets.map((s) => s.sourceDocId),
    ['d1', 'd2'], // 原序保持 = 精排被跳过
  );
  assert.equal(report?.reranked, false);
});
