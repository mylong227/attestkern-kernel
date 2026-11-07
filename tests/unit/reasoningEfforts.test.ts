/** 推理档位单一来源与跨 provider 映射（2026-11-07 审计 P2）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { REASONING_EFFORTS } from '../../src/contracts/ports/model/reasoningEffort.ts';
import { ModelReasoningEfforts } from '../../src/kernel/adapters/model/modelReasoningEfforts.ts';

test('REASONING_EFFORTS：七档且与映射表键集一致', () => {
  assert.deepEqual(
    [...REASONING_EFFORTS],
    ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  );
  for (const effort of REASONING_EFFORTS) {
    if (effort === 'none') continue;
    const thinking = ModelReasoningEfforts.toAnthropic(effort);
    assert.ok(thinking !== undefined);
    const payload = thinking['thinking'] as { readonly budget_tokens?: unknown } | undefined;
    assert.equal(typeof payload?.budget_tokens, 'number');
  }
});

test('ModelReasoningEfforts：未知档位在 Anthropic 侧 fail-closed', () => {
  assert.throws(() => ModelReasoningEfforts.toAnthropic('ultra'), /reasoningEffort|不支持|未知/u);
});
