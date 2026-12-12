/**
 * 审批命令匹配的规范化（2026-12-11 CR P1-5）。
 *
 * 现场缺陷：`RuleApproval` 用裸 `target.startsWith(prefix)` 匹配，内置 deny 规则
 * `rm `/`del ` 因此可被大小写、前导空白、制表符、复合命令绕开（实测 `RM -rf /` 判 allow）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RuleApproval } from '../../src/kernel/adapters/approval/ruleApproval.ts';
import { BUILTIN_APPROVAL_RULES } from '../../src/kernel/adapters/approval/builtinApprovalRules.ts';

const request = (target: string): { sessionId: string; toolName: string; target: string; args: Record<string, unknown> } => ({
  sessionId: 's',
  toolName: 'shell',
  target,
  args: {},
});

const builtin = new RuleApproval({ rules: BUILTIN_APPROVAL_RULES, defaultDecision: 'allow' });

test('内置 deny 规则：大小写 / 前导空白 / 制表符 / 复合命令都拒绝', async () => {
  for (const command of [
    'rm -rf /',
    'RM -rf /',
    ' rm -rf /',
    'rm\t-rf /',
    'rm   -rf   /',
    'echo hi && rm -rf /',
  ]) {
    assert.equal(await builtin.decide(request(command)), 'deny', `应拒绝：${JSON.stringify(command)}`);
  }
});

test('内置 deny 规则：token 边界（rmdir 不得被 rm 规则误伤）', async () => {
  assert.equal(await builtin.decide(request('rmdir /s C:\\x')), 'allow');
  assert.equal(await builtin.decide(request('rmx -rf /')), 'allow');
});

test('commandPrefix 规范化：多空格与小写规则同样命中', async () => {
  const approval = new RuleApproval({
    rules: [{ toolName: 'shell', commandPrefix: 'Python -M ', decision: 'deny' }],
    defaultDecision: 'allow',
  });
  assert.equal(await approval.decide(request('python   -m  pytest')), 'deny');
  assert.equal(await approval.decide(request('pythonx -m pytest')), 'allow');
});

test('commandGlob 规范化：大小写与空白折叠后仍按 glob 语义匹配', async () => {
  const approval = new RuleApproval({
    rules: [{ toolName: 'shell', commandGlob: 'Git   Push*', decision: 'deny' }],
    defaultDecision: 'allow',
  });
  assert.equal(await approval.decide(request('git push origin main')), 'deny');
  assert.equal(await approval.decide(request('git status')), 'allow');
});

test('permitsEverything 自述：只有 defaultDecision=allow 才声明放权（2026-12-12 CR P1-1）', () => {
  assert.equal(new RuleApproval({ rules: [] }).permitsEverything, false);
  assert.equal(new RuleApproval({ rules: [], defaultDecision: 'deny' }).permitsEverything, false);
  assert.equal(new RuleApproval({ rules: [], defaultDecision: 'ask' }).permitsEverything, false);
  assert.equal(new RuleApproval({ rules: [], defaultDecision: 'allow' }).permitsEverything, true);
});
