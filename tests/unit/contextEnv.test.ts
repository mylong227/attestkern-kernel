/**
 * 上下文环境旋钮（ContextEnv）判据：一次解析、只读快照、0 合法、非法回落默认。
 * 以及 RecallKnobs 的 `opts > env > 默认` 三级优先级。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextEnv } from '../../src/kernel/context/contextEnv.ts';
import { RecallKnobs } from '../../src/kernel/context/recallKnobs.ts';

test('ContextEnv：空环境取全部默认（不读真机变量）', () => {
  const env = ContextEnv.fromProcess({});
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
});

test('ContextEnv：显式值生效；0 合法；非法数值回落默认', () => {
  const env = ContextEnv.fromProcess({
    OMNI_RRF_K: '7',
    OMNI_SEM_WEIGHT: '0',
    OMNI_BM25_FLOOR: '0.25',
    OMNI_MERGE_SYMBOLS: '0',
    OMNI_CHUNK_RECALL: '1',
    OMNI_FULL_FILE_DOC: '1',
    OMNI_DOC_MODE: 'id',
    OMNI_GRAPH_SIGNAL: '1',
    OMNI_GRAPH_WEIGHT: '0',
    OMNI_PAYLOAD: 'full',
    OMNI_RERANK: '1',
    OMNI_RM3: '1',
  });
  assert.equal(env.rrfK, 7);
  assert.equal(env.semWeight, 0);
  assert.equal(env.bm25Floor, 0.25);
  assert.equal(env.mergeSymbols, false);
  assert.equal(env.chunkRecall, true);
  assert.equal(env.fullFileDoc, true);
  assert.equal(env.docMode, 'id');
  assert.equal(env.graphSignal, true);
  assert.equal(env.graphWeight, 0);
  assert.equal(env.payload, 'full');
  assert.equal(env.rerank, true);
  assert.equal(env.prf, true);

  const invalid = ContextEnv.fromProcess({ OMNI_RRF_K: 'NaN', OMNI_SEM_WEIGHT: '-1' });
  assert.equal(invalid.rrfK, 60, '非法值必须回落默认');
  assert.equal(invalid.semWeight, 1, '小于下界必须回落默认');
});

test('RecallKnobs：opts > env > 默认；注入 env 后不再读进程环境', () => {
  const env = ContextEnv.fromProcess({
    OMNI_RRF_K: '9',
    OMNI_MERGE_SYMBOLS: '0',
    OMNI_PAYLOAD: 'full',
  });
  const knobs = new RecallKnobs({}, env);
  assert.equal(knobs.rrfK, 9);
  assert.equal(knobs.mergeSymbols, false);
  assert.equal(knobs.payloadShape, 'full');

  const explicit = new RecallKnobs(
    { rrfK: 3, mergeSymbols: true, payloadShape: 'degrade' },
    env,
  );
  assert.equal(explicit.rrfK, 3, '显式 opts 必须压过 env');
  assert.equal(explicit.mergeSymbols, true);
  assert.equal(explicit.payloadShape, 'degrade');
});
