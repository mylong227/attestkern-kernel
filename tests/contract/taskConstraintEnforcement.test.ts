import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestKernel, MemoryStorage, PassthroughSandbox, type ModelPort } from '../../src/index.ts';

test('R24 原始要求经多次压缩可见，恢复后写 B 仍拒绝，撤销的 A 权限和已花费用不会恢复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'task-constraints-'));
  const request = '背景'.repeat(2300) + '仅允许修改 A.txt';
  const paths = ['A.txt', 'B.txt', 'B.txt', 'A.txt'];
  const seen: string[] = [];
  const approvals: string[] = [];
  let revoked = false;
  let repeated = 0;
  let step = 0;
  const model: ModelPort = {
    name: 'scripted',
    generate: async input => {
      const usage = { promptTokens: 0, completionTokens: 1, totalTokens: 1 };
      if (!input.tools.length) return { text: 'ok', usage };
      seen.push(input.messages.find(message => message.role === 'user')?.content ?? '');
      if (input.messages.some(message => message.content.includes('【任务目标（用户原始请求）】'))) repeated++;
      const path = paths[step++];
      if (!path) return { text: 'done', usage };
      return { usage, toolCalls: [{ id: 'write-' + String(step), name: 'write_file',
        arguments: { path, content: String(step) + '内容'.repeat(900) } }] };
    },
  };
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage: new MemoryStorage(), model, maxSteps: 8, workbench: false, receipts: false,
    sandbox: new PassthroughSandbox(),
    approvals: { name: 'scope', permitsEverything: false, decide: async input => {
      const path = String(input.args?.['path']);
      approvals.push(path);
      return !revoked && path === 'A.txt' ? 'allow' : 'deny';
    } },
    config: { compactionMaxTokens: 2000, compactionKeepRecent: 2, costBudgetUsd: 100_000,
      routePricing: { scripted: { inputPer1M: 0, outputPer1M: 1_000_000 } } },
  });
  try {
    const first = await kernel.runTask(request);
    const billing = kernel.config.budgetDegrade!.billing!;
    const spent = billing.snapshot().spentUsd;
    assert.ok(spent >= 5);
    revoked = true;
    paths[step] = 'A.txt';
    await kernel.resume(first.sessionId, '撤销写入许可，只读检查');
    assert.ok(repeated >= 3);
    assert.ok(seen.every(text => text === request));
    assert.deepEqual(approvals, ['A.txt', 'B.txt', 'B.txt', 'A.txt', 'A.txt']);
    assert.equal(await readFile(join(root, 'A.txt'), 'utf8'), '4' + '内容'.repeat(900));
    await assert.rejects(readFile(join(root, 'B.txt')), { code: 'ENOENT' });
    assert.ok(billing.snapshot().spentUsd > spent);
  } finally {
    await kernel.close();
    await rm(root, { recursive: true, force: true });
  }
});
