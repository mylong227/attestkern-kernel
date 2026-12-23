/**
 * 覆盖补收口（批次 400b）：`util/tokenCount.ts` 残余分支。
 *
 * 基线（rows11）：0 语句 / 7 分支。补的是 mergeUsage 的单边缺省、缓存字段逐项合并、
 * cacheWrite/cacheCreation 的旧字段回退与 estimated 三态。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelUsage } from '../../../../src/contracts/ports/model/modelUsage.ts';
import { TokenCount } from '../../../../src/kernel/core/turn/tokenCount.ts';

/** 基础用量。 */
const usage = (patch: Partial<ModelUsage> = {}): ModelUsage => ({
  promptTokens: 1,
  completionTokens: 2,
  totalTokens: 3,
  ...patch,
});

test('mergeUsage：单边缺失时原样返回另一侧', () => {
  const only = usage({ estimated: true });
  assert.equal(TokenCount.mergeUsage(undefined, only), only);
  assert.equal(TokenCount.mergeUsage(only, undefined), only);
  assert.equal(TokenCount.mergeUsage(undefined, undefined), undefined);
});

test('mergeUsage：缓存字段按「任一侧有值即产出」合并，旧字段回退', () => {
  const left = usage({ cacheWritePromptTokens: 5, cachedPromptTokens: 2 });
  const right = usage({ cacheCreationPromptTokens: 7 });
  const merged = TokenCount.mergeUsage(left, right);
  assert.equal(merged?.cachedPromptTokens, 2);
  assert.equal(merged?.cacheWritePromptTokens, 12);
  assert.equal(merged?.cacheCreationPromptTokens, 7);
  assert.equal(merged?.promptTokens, 2);

  const legacyOnly = TokenCount.mergeUsage(
    usage({ cacheCreationPromptTokens: 4 }),
    usage({ cacheCreationPromptTokens: 6 }),
  );
  assert.equal(legacyOnly?.cacheWritePromptTokens, 10);

  const noCacheFields = TokenCount.mergeUsage(usage(), usage());
  assert.equal('cachedPromptTokens' in (noCacheFields ?? {}), false);
  assert.equal('cacheCreationPromptTokens' in (noCacheFields ?? {}), false);
  assert.equal('cacheWritePromptTokens' in (noCacheFields ?? {}), false);
});

test('mergeUsage：旧字段与归一字段交叉缺省时逐项回退', () => {
  const rightCache = TokenCount.mergeUsage(
    usage(),
    usage({ cachedPromptTokens: 3, cacheCreationPromptTokens: 4 }),
  );
  assert.equal(rightCache?.cachedPromptTokens, 3);
  assert.equal(rightCache?.cacheCreationPromptTokens, 4);
  assert.equal(rightCache?.cacheWritePromptTokens, 4);

  const leftLegacy = TokenCount.mergeUsage(usage({ cacheCreationPromptTokens: 4 }), usage());
  assert.equal(leftLegacy?.cacheWritePromptTokens, 4);

  const leftWrite = TokenCount.mergeUsage(usage({ cacheWritePromptTokens: 2 }), usage());
  assert.equal(leftWrite?.cacheWritePromptTokens, 2);

  const rightWrite = TokenCount.mergeUsage(usage(), usage({ cacheWritePromptTokens: 6 }));
  assert.equal(rightWrite?.cacheWritePromptTokens, 6);
});

test('mergeUsage：estimated 任一侧为 true 才产出', () => {
  assert.equal(TokenCount.mergeUsage(usage(), usage({ estimated: true }))?.estimated, true);
  assert.equal(TokenCount.mergeUsage(usage({ estimated: true }), usage())?.estimated, true);
  assert.equal('estimated' in (TokenCount.mergeUsage(usage(), usage()) ?? {}), false);
});
