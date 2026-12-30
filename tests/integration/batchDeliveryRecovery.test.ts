import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { AttestKernel, MemoryStorage, ModelCallError, PolicySandbox } from '../../src/index.ts';
import type { ModelPort } from '../../src/index.ts';
import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { setup } from '../fixtures/verificationPlan.ts';

test('第一批联调：断流与切换按次计费，压缩恢复只写一次，验收两个目录的最终版本', async () => {
  const { kernel, root, request, dispatched } = await setup();
  const rate = { inputPer1M: 0, outputPer1M: 1_000_000 };
  const ledger = new CostBudget(100_000, new Map([['A', rate], ['B', rate]]));
  const task = '背景'.repeat(2300) + '仅允许修改 left/index.cjs，禁止联网';
  const used = { promptTokens: 0, completionTokens: 1, totalTokens: 1 };
  const physical: string[] = [];
  const approvals: string[] = [];
  const primary: ModelPort = {
    name: 'A',
    generate: async () => {
      physical.push('A');
      throw new ModelCallError('unavailable', { retryable: true, usage: used });
    },
    stream: async (input, callbacks) => {
      if (!physical.length) callbacks.onText('partial');
      return primary.generate(input);
    },
  };
  let repeat = true;
  let compressed = false;
  const backup: ModelPort = {
    name: 'B',
    generate: async input => {
      physical.push('B');
      if (!input.tools.length) return { text: 'ok', usage: used };
      assert.ok(input.messages.some(message => message.role === 'user' && message.content === task));
      compressed ||= input.messages.some(message => message.content.includes('【任务目标（用户原始请求）】'));
      if (!repeat) return { text: 'done', usage: used };
      repeat = false;
      return { usage: used, toolCalls: [{ id: 'only-write', name: 'write_file',
        arguments: { path: 'left/index.cjs', content: 'module.exports = 42;\n' } }] };
    },
    stream: async input => backup.generate(input),
  };
  const model = new ModelRouter({ strategy: 'health-fallback', entries: [primary, backup].map(adapter => ({
    model: adapter.name, adapter: new BudgetedModel(adapter, ledger), capabilities: ['tools'],
  })) });
  const writer = await AttestKernel.create({
    workspaceRoot: root, model, storage: new MemoryStorage(), workbench: false, receipts: false,
    sandbox: new PolicySandbox({ workspaceRoot: root }),
    approvals: { name: 'one-path', permitsEverything: false, decide: async input => {
      approvals.push(input.toolName);
      return input.toolName === 'write_file' && input.args?.['path'] === 'left/index.cjs' ? 'allow' : 'deny';
    } },
    config: { compactionMaxTokens: 2000, compactionKeepRecent: 2, effectJournal: true },
  });
  onTestFinished(() => writer.close());
  const preview: string[] = [];
  await assert.rejects(model.stream({ messages: [{ role: 'user', content: task }], tools: [] },
    { onText: text => preview.push(text) }), { attempts: 1, retryable: false });
  assert.deepEqual(preview, ['partial']);
  assert.deepEqual(physical, ['A']);
  const first = await writer.runTask(task);
  repeat = true;
  const final = await writer.resume(first.sessionId, '继续检查');
  assert.ok(compressed);
  assert.deepEqual(approvals, ['write_file']);
  assert.equal(final.events.filter(event => event.type === 'tool_result').length, 1);
  assert.equal(readFileSync(join(root, 'left/index.cjs'), 'utf8'), 'module.exports = 42;\n');
  assert.equal(ledger.spentUsd, physical.length);
  assert.ok(physical.includes('B'));
  const plan = kernel.planVerification(request.paths);
  const { revision } = await kernel.verification.inspectWorkspace();
  assert.ok(plan.planId && revision && revision !== request.revision);
  const verification = await kernel.verification.execute(final.sessionId, { planId: plan.planId, revision, paths: request.paths });
  assert.deepEqual(dispatched, ['left', 'right']);
  assert.equal(verification.state, 'passed');
  assert.equal(kernel.deliveryReport({ ...final, verification }, { plan }).deliverable, false);
  // 独立检查两个文件的最终内容，为此受控场景提供与目录报告同版的审查证据。
  const files = request.paths.map(path => readFileSync(join(root, path), 'utf8'));
  assert.deepEqual(files, ['module.exports = 42;\n', 'module.exports = 42']);
  const review = {
    schemaVersion: 1, state: 'completed', coverage: 'complete', required: true, findings: 0, blocking: 0,
    reason: 'reviewed-patch', revision, coverageId: verification.coverageId!,
    patchId: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
  } as const;
  const report = kernel.deliveryReport({ ...final, verification, review }, { plan, review: true });
  assert.equal(report.deliverable, true, report.reasons.join(','));
  const checks = verification.checks!.map((item, index) => index === 0 ? item
    : { ...item, verification: { ...item.verification, revision: request.revision } });
  assert.equal(kernel.deliveryReport({ ...final, review, verification: { ...verification, checks } }, { plan, review: true }).deliverable, false);
});
