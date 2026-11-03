/**
 * 契约测试：审批端口（fail-closed 面）。
 *
 * 锁的是**端口语义**，不是某个实现的细节：
 *  - `deny` 优先于 `ask`，`ask` 优先于 `allow`；
 *  - 规则未覆盖时缺省 `deny`（不是 allow）；
 *  - `ask` 没有回调时按 `deny` 处理（不能因为「没人能回答」就放行）；
 *  - 工具名 / 命令前缀 / 命令 glob 三类约束，以及 prefix 与 glob 的**合取**。
 *
 * 只经公开入口（`src/index.ts`）导入，保证这些行为是**对外承诺**而不是内部巧合。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ApprovalRequest } from '../../src/index.ts';
import { AutoApproval, DenyApproval, RuleApproval } from '../../src/index.ts';

/** 造一个审批请求（只覆盖本文件关心的字段）。 */
const req = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  sessionId: 's-contract-approval',
  toolName: 'shell',
  target: 'echo hi',
  ...overrides,
});

test('DenyApproval 拒绝任何请求（fail-closed 基线）', async () => {
  assert.equal(await new DenyApproval().decide(req()), 'deny');
});

test('AutoApproval 放行任何请求（对照组）', async () => {
  assert.equal(await new AutoApproval().decide(req()), 'allow');
});

test('RuleApproval：规则未覆盖时缺省 deny', async () => {
  const approval = new RuleApproval({ rules: [] });
  assert.equal(await approval.decide(req()), 'deny');
});

test('RuleApproval：显式 defaultDecision=allow 才放行未覆盖请求', async () => {
  const approval = new RuleApproval({ rules: [], defaultDecision: 'allow' });
  assert.equal(await approval.decide(req()), 'allow');
});

test('RuleApproval：deny 优先于 allow（多规则命中聚合）', async () => {
  const approval = new RuleApproval({
    rules: [
      { toolName: 'shell', decision: 'allow' },
      { toolName: 'shell', decision: 'deny' },
    ],
  });
  assert.equal(await approval.decide(req()), 'deny');
});

test('RuleApproval：ask 命中但无回调时按 deny 处理', async () => {
  const approval = new RuleApproval({ rules: [{ toolName: 'shell', decision: 'ask' }] });
  assert.equal(await approval.decide(req()), 'deny');
});

test('RuleApproval：ask 命中且提供回调时采用回调裁决', async () => {
  const approval = new RuleApproval({
    rules: [{ toolName: 'shell', decision: 'ask' }],
    askHandler: async () => 'allow',
  });
  assert.equal(await approval.decide(req()), 'allow');
});

test('RuleApproval：ask 优先于 allow', async () => {
  const approval = new RuleApproval({
    rules: [
      { toolName: 'shell', decision: 'allow' },
      { toolName: 'shell', decision: 'ask' },
    ],
    askHandler: async () => 'deny',
  });
  assert.equal(await approval.decide(req()), 'deny');
});

test('RuleApproval：ask 回调拿到的就是原请求（不丢字段）', async () => {
  let seen: ApprovalRequest | undefined;
  const approval = new RuleApproval({
    rules: [{ toolName: 'shell', decision: 'ask' }],
    askHandler: async (request) => {
      seen = request;
      return 'allow';
    },
  });
  await approval.decide(req({ target: 'npm test', args: { command: 'npm test' } }));
  assert.equal(seen?.target, 'npm test');
  assert.deepEqual(seen?.args, { command: 'npm test' });
});

test('RuleApproval：工具名精确匹配（其他工具落回缺省 deny）', async () => {
  const approval = new RuleApproval({ rules: [{ toolName: 'write_file', decision: 'allow' }] });
  assert.equal(await approval.decide(req({ toolName: 'shell' })), 'deny');
  assert.equal(await approval.decide(req({ toolName: 'write_file', target: 'a.txt' })), 'allow');
});

test('RuleApproval：commandPrefix 匹配命令前缀', async () => {
  const approval = new RuleApproval({ rules: [{ commandPrefix: 'git ', decision: 'allow' }] });
  assert.equal(await approval.decide(req({ target: 'git status' })), 'allow');
  assert.equal(await approval.decide(req({ target: 'npm test' })), 'deny');
});

test('RuleApproval：commandGlob 整串匹配', async () => {
  const approval = new RuleApproval({ rules: [{ commandGlob: 'git status*', decision: 'allow' }] });
  assert.equal(await approval.decide(req({ target: 'git status --short' })), 'allow');
  assert.equal(await approval.decide(req({ target: 'git push' })), 'deny');
});

test('RuleApproval：prefix 与 glob 同时给出时须同时满足（合取）', async () => {
  const approval = new RuleApproval({
    rules: [{ commandPrefix: 'npm ', commandGlob: 'npm run *', decision: 'allow' }],
  });
  assert.equal(await approval.decide(req({ target: 'npm run build' })), 'allow');
  assert.equal(await approval.decide(req({ target: 'npm install' })), 'deny');
});
