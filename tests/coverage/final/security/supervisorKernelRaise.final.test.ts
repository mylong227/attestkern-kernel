/**
 * 分域覆盖率收口（supervisor 域）：`SupervisorKernel.raise` 的「取更严者」两侧。
 *
 * 已有用例只走了「候选更严」的方向；这里补上「当前已更严（含相等）」的方向，
 * 把多工具并存时的取严逻辑钉死：迭代顺序不会把已经收紧的模式放松回去。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SupervisorKernel } from '../../../../src/kernel/supervisor/supervisorKernel.ts';

test('多工具取严：后出现的较松候选不得把已收紧的模式放松回去', () => {
  const kernel = new SupervisorKernel({ hazardousTools: ['shell'] });
  // 先让 toolA 用 4 个样本（2 失败 = 0.5）把模式推到 safe。
  kernel.report('toolA', 'success');
  kernel.report('toolA', 'success');
  kernel.report('toolA', 'failure');
  kernel.report('toolA', 'failure');
  assert.equal(kernel.mode(), 'safe');
  // toolB 是危险工具且只有 1 个样本：样本不足只按 degraded 候选上报。
  // 迭代到 toolB 时当前候选已是 safe（更严）⇒ raise 必须返回 safe，模式不得回落到 degraded。
  kernel.report('shell', 'failure');
  assert.equal(kernel.mode(), 'safe');
});
