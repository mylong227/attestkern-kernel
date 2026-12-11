/**
 * 上下文旋钮（ContextEnv）判据：出厂默认值固定、只读；显式参数优先于默认。
 *
 * 这些旋钮已不再读 `ATTESTKERN_*`（2026-11-22 收敛）：评测参数经 `RepoMapContextOptions`
 * / `RecallKnobs` 显式传入，避免进程环境成为隐式全局开关。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextEnv } from '../../src/kernel/context/contextEnv.ts';
import { RecallKnobs } from '../../src/kernel/context/recallKnobs.ts';

test('ContextEnv：出厂默认值固定（不读进程环境）', () => {
  const env = ContextEnv.defaults();
  assert.equal(env.rrfK, 60);
  assert.equal(env.semWeight, 1);
  assert.equal(env.bm25Floor, 0);
  assert.equal(env.mergeSymbols, true);
  assert.equal(env.chunkRecall, false);
  assert.equal(env.fullFileDoc, false);
  assert.equal(env.docMode, 'snip');
  assert.equal(env.graphSignal, false);
  assert.equal(env.graphWeight, 1);
  assert.equal(env.payload, 'tiered');
  assert.equal(env.rerank, false);
  assert.equal(env.prf, false);
  assert.equal(ContextEnv.defaults(), ContextEnv.defaults(), '默认实例必须共享');
});

test('RecallKnobs：显式 opts 覆盖默认；0 合法', () => {
  const knobs = new RecallKnobs(
    {
      rrfK: 7,
      semWeight: 0,
      bm25Floor: 0.25,
      mergeSymbols: false,
      chunkRecall: true,
      fullFileDoc: true,
      docMode: 'id',
      graphSignal: true,
      graphWeight: 0,
      payloadShape: 'full',
    },
    ContextEnv.defaults(),
  );
  assert.equal(knobs.rrfK, 7);
  assert.equal(knobs.semWeight, 0);
  assert.equal(knobs.bm25Floor, 0.25);
  assert.equal(knobs.mergeSymbols, false);
  assert.equal(knobs.chunkRecall, true);
  assert.equal(knobs.fullFileDoc, true);
  assert.equal(knobs.docMode, 'id');
  assert.equal(knobs.graphSignal, true);
  assert.equal(knobs.graphWeight, 0);
  assert.equal(knobs.payloadShape, 'full');
});
