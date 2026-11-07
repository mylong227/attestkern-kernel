/** 回合成功沉淀判据（workflow 记忆）——2026-11-07 审计 P0 回归。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';

test('isWorkflowSuccess：核验失败（failed）不得沉淀为成功模板', () => {
  assert.equal(
    TurnRunner.isWorkflowSuccess({ truncated: false, aborted: false, verificationState: 'failed' }),
    false,
    'failed（含 VRR-Stop 止损）表示未取得通过结论，不能当成功经验',
  );
  assert.equal(
    TurnRunner.isWorkflowSuccess({
      truncated: false,
      aborted: false,
      verificationState: 'unverified',
    }),
    false,
  );
  assert.equal(
    TurnRunner.isWorkflowSuccess({ truncated: false, aborted: false, verificationState: 'not-run' }),
    true,
  );
  assert.equal(
    TurnRunner.isWorkflowSuccess({ truncated: true, aborted: false, verificationState: 'not-run' }),
    false,
  );
  assert.equal(
    TurnRunner.isWorkflowSuccess({ truncated: false, aborted: true, verificationState: 'not-run' }),
    false,
  );
  // 未上报（旧实现/测试）按成功处理，保持既有兼容语义。
  assert.equal(TurnRunner.isWorkflowSuccess({ truncated: false, aborted: false }), true);
});
