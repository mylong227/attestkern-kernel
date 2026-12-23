/**
 * 检索索引必须幂等（2026-11-08 审计 P1 回归）。
 *
 * 背景：`SessionRecorder` 每个回合都会 resume 同一段历史并把它重新索引进**共享**
 * `runtime.retrieval`（`agent.ts` 每回合新建 SessionRecorder）。旧 `Bm25MemoryIndex.index`
 * 无条件 `push` ⇒ 同一会话 resume N 次索引里就有 N 份重复文档：`size` 随续跑次数单调膨胀、
 * `memory_search` 对同一段历史返回多条重复命中。本文件钉住两条不变量：
 *  A. 同 id 重复索引不增长 `size`（upsert）；
 *  B. 检索不产生重复命中；同 id 正文更新后命中反映新内容，`remove` 仍能反注册。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import type { RetrievalDoc } from '../../src/contracts/ports/retrieval/retrievalDoc.ts';

test('同一会话两代 SessionRecorder 重复索引同一事件：size 不增长、命中不重复', () => {
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('sess-idem', '历史结论：quantum-widget 的入口在 alpha.ts'));
  const retrieval = new Bm25MemoryIndex();

  const first = new SessionRecorder(log, new SilentEventPort(), 'sess-idem', retrieval);
  assert.equal(retrieval.size, 1, '首代记录器索引 1 条历史');
  assert.equal(first.sessionId(), 'sess-idem');

  // 第二代记录器（模拟下一回合/下次 resume）对同一段历史再索引一次。
  void new SessionRecorder(log, new SilentEventPort(), 'sess-idem', retrieval);
  assert.equal(retrieval.size, 1, '重复索引同一事件不得追加重复文档（幂等 upsert）');

  const hits = retrieval.search('quantum-widget', 5, 'sess-idem');
  assert.equal(hits.length, 1, '同一段历史不得返回多条重复命中');
  assert.match(hits[0]?.doc.text ?? '', /quantum-widget/u);
});

test('同 id 正文更新：size 不变、命中反映新内容（BM25 内核整体重建）', () => {
  const retrieval = new Bm25MemoryIndex();
  const base: RetrievalDoc = {
    id: 'evt-1',
    sessionId: 'sess-update',
    seq: 0,
    role: 'user',
    text: '旧内容 alphaonly',
    ts: new Date().toISOString(),
  };
  retrieval.index(base);
  assert.equal(retrieval.search('alphaonly', 5, 'sess-update').length, 1);

  retrieval.index({ ...base, text: '新内容 betaonly' });
  assert.equal(retrieval.size, 1, '同 id 更新不得新增文档');
  assert.equal(retrieval.search('alphaonly', 5, 'sess-update').length, 0, '旧正文不得再命中');
  assert.equal(retrieval.search('betaonly', 5, 'sess-update').length, 1, '新正文必须可命中');
});

test('remove 后位置表重建：剩余文档仍可检索，重新索引被移除的 id 可再次命中', () => {
  const retrieval = new Bm25MemoryIndex();
  const doc = (id: string, text: string): RetrievalDoc => ({
    id,
    sessionId: 'sess-remove',
    seq: 0,
    role: 'user',
    text,
    ts: new Date().toISOString(),
  });
  retrieval.index(doc('e1', 'alphaonly 保留内容'));
  retrieval.index(doc('e2', 'betaonly 撤销内容'));
  assert.equal(retrieval.size, 2);

  assert.equal(retrieval.remove(['e2']), 1);
  assert.equal(retrieval.size, 1);
  assert.equal(retrieval.search('alphaonly', 5, 'sess-remove').length, 1, '保留下来的文档仍可命中');

  retrieval.index(doc('e2', 'betaonly 重新写入'));
  assert.equal(retrieval.size, 2, '被移除的 id 重新索引必须作为新文档加入');
  assert.equal(retrieval.search('betaonly', 5, 'sess-remove').length, 1);
});
