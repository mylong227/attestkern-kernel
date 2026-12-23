/**
 * 重试合并与退避上界的判据（2026-12-05 CR P2）。
 *
 *  - `cacheWritePromptTokens` 是归一字段：重试合并后不得丢；
 *  - `Retry-After` 是服务端明确要求，不得被指数退避的 `maxDelayMs`（默认 15s）截断。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { TokenCount } from '../../src/kernel/core/turn/tokenCount.ts';

test('mergeUsage 保留归一字段 cacheWritePromptTokens（含旧字段回退）', () => {
  const merged = TokenCount.mergeUsage(
    { promptTokens: 1, completionTokens: 2, totalTokens: 3, cacheWritePromptTokens: 5 },
    { promptTokens: 1, completionTokens: 2, totalTokens: 3, cacheCreationPromptTokens: 7 },
  );
  assert.equal(merged?.cacheWritePromptTokens, 12);
});

test('Retry-After 不被 maxDelayMs 截断', async () => {
  const waits: number[] = [];
  let attempts = 0;
  const provider: ModelPort = {
    name: 'retry-after',
    generate: async (): Promise<ModelOutput> => {
      attempts += 1;
      if (attempts === 1) {
        throw new ModelCallError('rate limited', { status: 429, retryable: true, retryAfterMs: 60_000 });
      }
      return { text: 'ok' };
    },
  };
  const model = new RetryingModel(
    provider,
    { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 15, jitter: 0 },
    async (ms) => { waits.push(ms); },
  );
  const output = await model.generate({ messages: [], tools: [] } as unknown as ModelRequest);
  assert.equal(output.text, 'ok');
  assert.deepEqual(waits, [60_000], '服务端要求等 60s 就等 60s（独立上界，不压到 15s）');
});
