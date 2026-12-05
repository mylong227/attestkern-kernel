/**
 * `UsageCacheHit` 的口径：缓存命中率 = Σ命中 prompt / Σprompt，且**未知 ≠ 0 命中**。
 *
 * 为什么单列：端点没回传缓存字段时若按 0 计入分母，会把「没有数据」误算成「缓存全未命中」，
 * 系统性拉低平均命中率（与 `ModelUsage.cachedPromptTokens` 的缺值语义同一契约）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { UsageCacheHit } from '../../scripts/eval/lib/UsageCacheHit.ts';

/** 一条带完整用量字段的消息（缓存字段按需给）。 */
const usageOf = (promptTokens: number, cachedPromptTokens?: number) => ({
  promptTokens,
  completionTokens: 0,
  totalTokens: promptTokens,
  ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
});

test('UsageCacheHit：没有可算样本记 `-`，不把「未上报」算成 0 命中', () => {
  assert.equal(UsageCacheHit.of([]), '-');
  assert.equal(UsageCacheHit.of([undefined]), '-');
  assert.equal(
    UsageCacheHit.of([usageOf(100), usageOf(100)]),
    '-',
    '全部运行都缺缓存字段 ⇒ 未知，不能报 0%',
  );
});

test('UsageCacheHit：只统计回传缓存字段的运行；0 命中是已知值，计入分母', () => {
  assert.equal(
    UsageCacheHit.of([usageOf(100, 40), usageOf(100)]),
    '40.0%',
    '未回传的那次不进分母（100 而不是 200）',
  );
  assert.equal(
    UsageCacheHit.of([usageOf(50, 0), usageOf(50, 50)]),
    '50.0%',
    '显式 0 命中是已知值，必须计入分母',
  );
});
