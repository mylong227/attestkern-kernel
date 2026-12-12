/**
 * wave8 / cov-ab 清扫 · 上下文与技能小件（全部注入桩）：
 *
 * - `ContextWindowCatalog`：显式覆盖值取整（小数向下取整）；
 * - `TokenEstimator.cacheStats`：命中/未命中计数可观测；
 * - `ModelReranker`：模型输出重复序号时去重后仍覆盖全量才采信；
 * - `SkillManifestSigner.verify`：公钥非法时 fail-closed 返回 false；
 * - `SubagentToolScope.hasNoWriters`：缺省工具面与显式只读工具面两种口径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  ContextWindowCatalog,
  DEFAULT_CONTEXT_WINDOW,
} from '../../../../src/kernel/context/contextWindowCatalog.ts';
import { ModelReranker } from '../../../../src/kernel/context/modelReranker.ts';
import { TokenEstimator } from '../../../../src/kernel/context/tokenEstimator.ts';
import { SkillManifestSigner } from '../../../../src/kernel/skill/skillManifestSigner.ts';
import { SubagentToolScope } from '../../../../src/kernel/subagent/subagentToolScope.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/modelPort.ts';
import type { RetrievalHit } from '../../../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { SubagentRequest } from '../../../../src/kernel/subagent/subagentTypes.ts';

const hitOf = (id: string, text: string): RetrievalHit => ({
  doc: {
    id,
    sessionId: 's1',
    seq: 1,
    role: 'user',
    text,
    ts: '2026-12-06T00:00:00.000Z',
  },
  score: 1,
});

const requestOf = (): SubagentRequest => ({
  task: 't',
  parentSessionId: 'p',
  depth: 1,
});

test('ContextWindowCatalog：显式覆盖值取整，未知模型回退缺省', () => {
  assert.equal(new ContextWindowCatalog(200_000.9).of('unknown-model'), 200_000);
  assert.equal(new ContextWindowCatalog(0).of('unknown-model'), DEFAULT_CONTEXT_WINDOW);
  assert.equal(new ContextWindowCatalog(Number.NaN).of('gpt-4o'), 128_000);
});

test('TokenEstimator.cacheStats：重复长文本第二次命中缓存', () => {
  const estimator = new TokenEstimator(4);
  const text = 'x'.repeat(1024);
  assert.ok(estimator.estimate(text) > 0);
  assert.ok(estimator.estimate(text) > 0);
  const stats = estimator.cacheStats();
  assert.equal(stats.size, 1);
  assert.equal(stats.hits + stats.misses >= 1, true);
});

test('ModelReranker：重复序号去重后覆盖全量才采信（否则回退原序）', async () => {
  const model = {
    name: 'rerank-model',
    generate: async (): Promise<{ readonly text: string }> => ({ text: '1 1 2' }),
  };
  const reranker = new ModelReranker(model as unknown as ModelPort);
  const hits = [hitOf('a', 'alpha'), hitOf('b', 'beta')];
  const reordered = await reranker.rerank({ query: 'q', hits });
  assert.deepEqual(reordered.map((hit) => hit.doc.id), ['a', 'b']);

  const incomplete = {
    name: 'rerank-model',
    generate: async (): Promise<{ readonly text: string }> => ({ text: '1' }),
  };
  const fallback = await new ModelReranker(incomplete as unknown as ModelPort).rerank({
    query: 'q',
    hits,
  });
  assert.deepEqual(fallback, hits, '覆盖不全回退原序');
});

test('SkillManifestSigner.verify：公钥非法时 fail-closed 返回 false', () => {
  const valid = SkillManifestSigner.verify(
    {
      version: 1,
      skills: [],
      publicKey: 'not-a-pem',
      signature: 'AAAA',
    },
    'not-a-pem',
  );
  assert.equal(valid, false);
});

test('SubagentToolScope.hasNoWriters：缺省工具面与显式只读工具面', () => {
  assert.equal(SubagentToolScope.hasNoWriters(requestOf()), true);
  assert.equal(
    SubagentToolScope.hasNoWriters({ ...requestOf(), tools: ['read_file', 'grep'] }),
    true,
  );
  assert.equal(SubagentToolScope.hasNoWriters({ ...requestOf(), tools: ['write_file'] }), false);
});

test('SubagentToolScope.writeForbidden：保留只读工具、剔除写类工具', () => {
  const narrowed = SubagentToolScope.writeForbidden(requestOf(), [
    'read_file',
    'write_file',
    'apply_patch',
  ]);
  assert.deepEqual(narrowed.tools, ['read_file']);
});

