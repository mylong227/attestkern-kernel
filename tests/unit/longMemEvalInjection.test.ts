/**
 * LongMemEval 注入模式判据（M62）：推入式供给（M60 编排）下的 recall@k / MRR 计算正确性、
 * 预算裁剪路径、与拉取式口径（score）互不干扰。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { LongMemEval } from '../../src/kernel/eval/longMemEval.ts';
import type { LongMemEvalCase } from '../../src/kernel/eval/longMemEval.ts';

/** 合成 case 池：问题词项与答案事实一一对应（BM25 可分），另含一例无命中。 */
const CASES: readonly LongMemEvalCase[] = [
  {
    id: 'c1',
    question: 'who likes alpha',
    answer: 'alice likes alpha',
    facts: [{ text: 'bob likes beta' }, { text: 'alice likes alpha' }, { text: 'carol likes gamma' }],
  },
  {
    id: 'c2',
    question: 'delta repository status',
    answer: 'delta repository is clean',
    facts: [{ text: 'delta repository is clean' }, { text: 'echo pipeline failed' }],
  },
  {
    id: 'c3',
    question: 'completely unrelated zeta words',
    answer: 'the omega fact never indexed',
    facts: [{ text: 'unrelated filler text one' }, { text: 'unrelated filler text two' }],
  },
];

test('m62-retrieval-bench: 注入模式 recall@k / MRR 计算正确（合成池 2 命中 1 未命中）', async () => {
  const report = await LongMemEval.scoreInjection(
    CASES,
    () => new Bm25MemoryIndex(),
    4,
    4000,
  );
  assert.equal(report.cases, 3);
  assert.equal(report.hits, 2);
  assert.equal(report.recallAtK, 2 / 3);
  assert.ok(report.mrr > 0 && report.mrr <= 1);
  // c1 命中：答案事实含唯一词项 alpha，应排进结果。
  const c1 = report.results.find((r) => r.id === 'c1');
  assert.equal(c1?.hit, true);
  assert.ok(c1?.rank !== null && c1?.rank >= 1);
  // c3 无命中：问题词项与事实池零重叠。
  const c3 = report.results.find((r) => r.id === 'c3');
  assert.equal(c3?.hit, false);
  assert.equal(c3?.rank, null);
  // 预算档位如实随报告返回（供预算 vs recall@k 曲线）。
  assert.deepEqual(report.budget, { maxSnippets: 4, maxTokens: 4000 });
});

test('m62-retrieval-bench: 预算裁剪路径——token 上界收紧到 1 ⇒ 全部跳过 ⇒ 全未命中', async () => {
  const report = await LongMemEval.scoreInjection(
    CASES.slice(0, 1),
    () => new Bm25MemoryIndex(),
    4,
    1,
  );
  assert.equal(report.hits, 0);
  assert.deepEqual(report.results[0]?.retrieved, []);
});

test('m62-retrieval-bench: case 间隔离——每 case 独立索引，前例事实不串扰后例', async () => {
  const leakyCases: readonly LongMemEvalCase[] = [
    {
      id: 'a1',
      question: 'alpha unique',
      answer: 'alpha unique fact',
      facts: [{ text: 'alpha unique fact' }],
    },
    {
      id: 'a2',
      question: 'nothing here',
      answer: 'alpha unique fact',
      facts: [{ text: 'totally different words' }],
    },
  ];
  const report = await LongMemEval.scoreInjection(
    leakyCases,
    () => new Bm25MemoryIndex(),
    4,
    4000,
  );
  // a2 的答案是 a1 的事实：若索引串扰，a2 会假命中；独立索引 ⇒ 不命中。
  const a2 = report.results.find((r) => r.id === 'a2');
  assert.equal(a2?.hit, false);
});
