/**
 * cov-200b / retrieval 残余缺口：活动会话保留（retain/release）与淘汰时的会话豁免。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RetrievalDoc } from '../../../../src/contracts/ports/retrieval/retrievalDoc.ts';
import { Bm25MemoryIndex } from '../../../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';

const docOf = (id: string, sessionId: string, text: string): RetrievalDoc => ({
  id,
  sessionId,
  seq: 1,
  role: 'user',
  text,
  ts: '2026-01-01T00:00:00.000Z',
});

test('Bm25MemoryIndex：活动会话文档不参与淘汰，release 后回到可淘汰集合', () => {
  const index = new Bm25MemoryIndex({ maxDocs: 1, maxChars: 1_000 });
  index.retainSession('active');
  index.index(docOf('a', 'active', 'alpha beta'));
  index.index(docOf('b', 'other', 'gamma delta'));

  assert.equal(index.size, 1);
  assert.equal(index.evictions, 1);
  assert.equal(index.search('alpha', 5)[0]?.doc.id, 'a');

  index.releaseSession('active');
  index.index(docOf('c', 'other', 'epsilon zeta'));
  assert.equal(index.size, 1);
  assert.equal(index.evictions, 2);
});
