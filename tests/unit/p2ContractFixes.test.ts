/** P2 批次二：意图策略/来源追踪/预算命名回归。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolIntentPolicy } from '../../src/kernel/security/toolIntentPolicy.ts';
import { ProvenanceTracker } from '../../src/kernel/core/session/provenanceTracker.ts';

test('ToolIntentPolicy：plan_/todo_ 归 state；checkpoint/rollback 仍归 delete（死分支修复）', () => {
  assert.equal(ToolIntentPolicy.classify({ id: 'c', name: 'plan_write', arguments: {} }).kind, 'state');
  assert.equal(ToolIntentPolicy.classify({ id: 'c', name: 'todo_write', arguments: {} }).kind, 'state');
  assert.equal(
    ToolIntentPolicy.classify({ id: 'c', name: 'checkpoint', arguments: {} }).kind,
    'delete',
  );
});

test('ToolIntentPolicy：shutdown/reboot 只在命令位置命中（注释正文不误报）', () => {
  const mention = ToolIntentPolicy.classify({
    id: 'c',
    name: 'shell',
    arguments: { command: 'echo "reboot handling docs"' },
  });
  assert.notEqual(mention.risk, 'high');
  const real = ToolIntentPolicy.classify({
    id: 'c',
    name: 'shell',
    arguments: { command: 'sudo shutdown -h now' },
  });
  assert.equal(real.risk, 'high');
});

test('ProvenanceTracker：多行片段按 JSON 转义形态命中（不再系统性漏检）', () => {
  const tracker = new ProvenanceTracker();
  const multiline = '第一行注入内容需要足够长\n第二行继续注入内容也需要足够长';
  tracker.observe(multiline);
  assert.equal(tracker.isTainted({ command: multiline }), true);
  assert.equal(tracker.isTainted({ command: 'echo harmless' }), false);
});
