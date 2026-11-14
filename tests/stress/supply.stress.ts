/**
 * 多会话检索供给压力（M70）：8 会话并发 × 检索供给 on × BM25 索引——
 * 会话隔离（snippet 不跨会话漏召回）、有界延迟、无异常逃逸。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { RetrievalContextSupply } from '../../src/kernel/context/retrievalContextSupply.ts';

const SESSIONS = 8;
const STEPS = 25;
const DOCS_PER_SESSION = 50;

test('压力：8 会话并发检索供给——零跨会话漏召回 + 有界延迟 + 无异常逃逸', async () => {
  // 每会话独立后端（隔离语义的实际形态：跨会话同后端靠 sessionId 过滤——
  // 供给端口不带 sessionId ⇒ 独立后端是隔离保证的充分条件）。
  const makeSession = async (sessionId: string) => {
    const retrieval = new Bm25MemoryIndex();
    for (let i = 0; i < DOCS_PER_SESSION; i++) {
      retrieval.index({
        id: `${sessionId}-doc-${i}`,
        sessionId,
        seq: i,
        role: 'user',
        text: `会话 ${sessionId} 的第 ${i} 条历史记录，包含关键词 session-${sessionId}-keyword-${i % 10}`,
        ts: '2026-11-14T00:00:00.000Z',
      });
    }
    const supply = new RetrievalContextSupply({
      retrieval,
      policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 600, rewriter: 'off', rerank: 'off' },
      estimatorOf: (text) => Math.ceil(text.length / 4),
    });
    const latencies: number[] = [];
    const sessionEvents = [
      { id: `${sessionId}-q`, sessionId, timestamp: '2026-11-14T00:00:00.000Z', type: 'user', payload: { content: `session-${sessionId}-keyword-3 的结论` } },
    ] as Parameters<RetrievalContextSupply['supply']>[0]['events'];
    for (let step = 0; step < STEPS; step++) {
      const t0 = performance.now();
      const snippets = await supply.supply({ events: sessionEvents });
      latencies.push(performance.now() - t0);
      // 隔离断言：snippet 来源文档全部属于本会话（docId 前缀）。
      for (const snippet of snippets) {
        assert.ok(
          snippet.sourceDocId.startsWith(`${sessionId}-`),
          `跨会话漏召回：${snippet.sourceDocId} 出现在 ${sessionId}`,
        );
      }
    }
    return latencies;
  };

  const t0 = performance.now();
  const allLatencies = await Promise.all(
    Array.from({ length: SESSIONS }, (_, i) => makeSession(`sess-${i}`)),
  );
  const wallMs = performance.now() - t0;
  // 全部会话正常完成（无异常逃逸 = Promise.all 未 reject）。
  assert.equal(allLatencies.length, SESSIONS);
  // 有界延迟：单次供给 p95 < 50ms（BM25 本地查询，热稳态应远低于此）。
  const all = allLatencies.flat().sort((a, b) => a - b);
  const p95 = all[Math.floor(all.length * 0.95)]!;
  assert.ok(p95 < 50, `p95 供给延迟 ${p95.toFixed(2)}ms 超界 50ms`);
  // 总墙钟有界（8 并发 × 25 步 ≈ 200 次供给，并发下 < 10s 宽松护栏）。
  assert.ok(wallMs < 10_000, `总墙钟 ${Math.round(wallMs)}ms 超界 10s`);
});
