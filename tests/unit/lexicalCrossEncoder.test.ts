import assert from 'node:assert/strict';
import { test } from 'vitest';
import { LexicalCrossEncoder } from '../../src/kernel/context/lexicalCrossEncoder.ts';
import type { RetrievalHit } from '../../src/contracts/ports/retrieval/retrievalHit.ts';

const hit = (id: string, text: string, seq = 1): RetrievalHit => ({
  doc: { id, sessionId: 's', seq, role: 'user', text, ts: '2026-12-15T00:00:00Z' },
  score: 0,
});

test('LexicalCrossEncoder：查询词重叠高的候选排前，保序保集（返回原对象）', async () => {
  const low = hit('low', '完全无关的内容');
  const high = hit('high', '团队偏好 pnpm 作为包管理器');
  const input = [low, high];
  const ranked = await new LexicalCrossEncoder().rerank({ query: 'pnpm 包管理器', hits: input });
  assert.equal(ranked[0]?.doc.id, 'high');
  assert.equal(ranked.length, input.length);
  assert.ok(ranked.every((item) => input.includes(item)), '不得新增或重写候选对象');
});

test('LexicalCrossEncoder：空查询/单候选/无命中稳序回退，不抛异常', async () => {
  const a = hit('a', 'alpha');
  const b = hit('b', 'beta');
  const encoder = new LexicalCrossEncoder();
  assert.deepEqual(await encoder.rerank({ query: '', hits: [b, a] }), [b, a]);
  assert.deepEqual(await encoder.rerank({ query: 'alpha', hits: [a] }), [a]);
  assert.deepEqual(await encoder.rerank({ query: 'zzz', hits: [b, a] }), [b, a], '全不命中时保持原序');
});

test('LexicalCrossEncoder：CJK 词块可命中，长文本截断后超出部分不参与打分', async () => {
  const encoder = new LexicalCrossEncoder();
  const cjk = hit('cjk', '广州雨季在四月');
  const filler = hit('filler', `${'x'.repeat(500)}广州`);
  const ranked = await encoder.rerank({ query: '广州', hits: [filler, cjk] });
  assert.equal(ranked[0]?.doc.id, 'cjk', '截断后尾部关键词不应贡献分数');
});
