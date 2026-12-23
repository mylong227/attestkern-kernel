/**
 * 会话记录器的检索索引生命周期（2026-11-07 审计 P0 回归）。
 *
 * 旧实现：resume/fork 只根据历史重算事件 seq，不把历史索引进 `RetrievalPort`——
 * `memory_search` 对本会话历史静默不可召回；rewind 又按「截断后条数」重算检索 seq，
 * 与「从未索引」的起点互斥。本文件钉住三条不变量：
 *  A. 构造时历史即可召回（resume/fork 语义成立）；
 *  B. 新事件照常可召回且不与历史冲突；
 *  C. rewind 后只剩保留区间的召回源（被撤销的结论搜不到）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';

test('resume：构造时回填历史检索索引（memory_search 能召回旧会话内容）', () => {
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('sess-resume', '历史结论：quantum-widget 的入口在 alpha.ts'));
  const retrieval = new Bm25MemoryIndex();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-resume', retrieval);
  const hits = retrieval.search('quantum-widget', 5, 'sess-resume');
  assert.equal(hits.length, 1, 'resume 后历史必须已索引');
  assert.match(hits[0]?.doc.text ?? '', /quantum-widget/u);

  // B：新事件继续索引，历史仍在（同一会话可召回两条）。
  recorder.user('补充：quantum-widget 还有 beta.ts');
  assert.equal(retrieval.search('quantum-widget', 5, 'sess-resume').length, 2);
});

test('rewind：截断区间的召回源被移除，保留区间仍可召回', () => {
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('sess-rewind', '保留：alphaonly'));
  const retrieval = new Bm25MemoryIndex();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-rewind', retrieval);
  recorder.user('撤销：betaonly');
  assert.equal(retrieval.search('betaonly', 5, 'sess-rewind').length, 1);

  const removed = recorder.rewindTo(1);
  assert.equal(removed, 1);
  assert.equal(retrieval.search('betaonly', 5, 'sess-rewind').length, 0, '被撤销内容不得再召回');
  assert.equal(retrieval.search('alphaonly', 5, 'sess-rewind').length, 1, '保留内容仍在');
});
