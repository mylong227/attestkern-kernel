/**
 * 覆盖率补测（final2 / context）：外溢预览 / 长时程状态件 / 模型精排 / token 记账的边界分支。
 *
 * 覆盖目标：
 *  - `SpillPolicy.preview`：按字节截断落在多字节字符中间时回退到字符边界；
 *  - `LongHorizonStateStore.parseFeaturesFile`：features 条目非对象 / 缺 description 时判损坏；
 *  - `LongHorizonStateStore.utf8TailWithinBytes`：尾部起点落在续字节时前移到字符边界；
 *  - `ModelReranker.rerank`：模型无文本输出、模型抛非 Error 都回退原序；
 *  - `TokenEstimator.reserveInput`：request 无 tools 时按空数组记账；
 *  - `TokenEstimator.accountableText`：文件/图像信封字段缺失时按空串拼接。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LongHorizonStateStore } from '../../../../src/kernel/context/longHorizonStateStore.ts';
import { ModelReranker } from '../../../../src/kernel/context/modelReranker.ts';
import { SpillPolicy } from '../../../../src/kernel/context/spillPolicy.ts';
import { TokenEstimator } from '../../../../src/kernel/context/tokenEstimator.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/modelPort.ts';
import type { ModelOutput } from '../../../../src/contracts/ports/model/model.ts';
import type { RetrievalHit } from '../../../../src/contracts/ports/retrieval/retrievalHit.ts';

const hitOf = (id: string): RetrievalHit => ({
  doc: { id, sessionId: 's', seq: 0, role: 'user', text: `text ${id}`, ts: '2026-01-01T00:00:00.000Z' },
  score: 1,
});

const modelOf = (generate: () => Promise<ModelOutput>): ModelPort =>
  ({ name: 'rerank-model', generate } as unknown as ModelPort);

test('SpillPolicy.preview：字节截断落在多字节字符中间时回退到字符边界', () => {
  const policy = new SpillPolicy({ maxInlineBytes: 100, previewBytes: 4 });
  // 「你」占 3 字节：limit=4 落在第二个字符的续字节上，回退后只剩第一个字符。
  assert.equal(policy.preview('你你'), '你');
  assert.equal(policy.preview('abc'), 'abc');
});

test('LongHorizonStateStore.parseFeaturesFile：features 条目形状守卫', () => {
  assert.equal(LongHorizonStateStore.parseFeaturesFile({ features: [42] }, 's'), undefined);
  assert.equal(LongHorizonStateStore.parseFeaturesFile({ features: [{ id: 'a' }] }, 's'), undefined);
  assert.equal(
    LongHorizonStateStore.parseFeaturesFile({ features: [{ id: '', description: 'd' }] }, 's'),
    undefined,
  );
  const valid = LongHorizonStateStore.parseFeaturesFile(
    { features: [{ id: 'a', description: 'd', passes: true }], title: 'T' },
    's',
  );
  assert.equal(valid?.features[0]?.id, 'a');
  assert.equal(valid?.title, 'T');
});

test('LongHorizonStateStore.utf8TailWithinBytes：尾部起点落在续字节时前移到字符边界', () => {
  const utf8 = new TextEncoder();
  const text = 'a你';
  assert.equal(utf8.encode(text).length, 4);
  const tail = LongHorizonStateStore.utf8TailWithinBytes(text, 2);
  assert.equal(tail, '', '起点落在两字节续字节区间内，前移后为空');
});

test('ModelReranker：无文本输出与非 Error 异常都回退原序', async () => {
  const hits = [hitOf('a'), hitOf('b')];
  const emptyText = await new ModelReranker(modelOf(async () => ({}))).rerank({ query: 'q', hits });
  assert.deepEqual(emptyText, hits);

  const throwing = new ModelReranker(
    modelOf(async () => {
      throw 'non-error';
    }),
  );
  assert.deepEqual(await throwing.rerank({ query: 'q', hits }), hits);
});

test('TokenEstimator.reserveInput：无 tools 时按空数组记账', () => {
  const estimator = new TokenEstimator();
  const withTools = estimator.reserveInput({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
  const withoutTools = estimator.reserveInput({ messages: [{ role: 'user', content: 'hi' }] } as never);
  assert.equal(withoutTools, withTools);
});

test('TokenEstimator.accountableText：附件信封字段缺失按空串拼接', () => {
  const text = TokenEstimator.accountableText({
    content: 'x',
    images: [{}, { url: 'u', mediaType: 'image/png' }],
    files: [{}, { name: 'n', mediaType: 'text/plain', url: 'f' }],
  });
  assert.ok(text.includes('x'));
  assert.ok(text.includes('u image/png'));
  assert.ok(text.includes('n text/plain f'));
});
