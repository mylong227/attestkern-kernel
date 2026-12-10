import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
import { RetryingModel } from '../../src/kernel/adapters/model/retryingModel.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import type { ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';

test('real Agent reserves finalization tokens and reports its usage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'optimization-budget-'));
  await writeFile(join(root, 'data.txt'), 'data');
  const requests: ModelRequest[] = [];
  const model: ModelPort = { name: 'budget-integration', generate: async (request) => {
    requests.push(request);
    return requests.length === 1 ? {
      toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: 'data.txt' } }],
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    } : { text: 'done', usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25 } };
  } };
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot: root, model, maxSteps: 1, turnTokenBudget: 100_000,
    storage: new MemoryStorage(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE, events: new SilentEventPort(),
  }));
  try {
    const result = await new Agent(runtime).runTask('read data.txt');
    assert.equal(requests.length, 2);
    assert.ok(requests[0]!.maxOutputTokens! > 0);
    assert.ok(requests[1]!.maxOutputTokens! > requests[0]!.maxOutputTokens!);
    assert.equal(result.usageTokens, 40);
  } finally { await runtime.dispose?.(); await rm(root, { recursive: true, force: true }); }
});

test('real Agent does not multiply exhausted model retries at the turn layer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'optimization-retry-'));
  let calls = 0;
  const model = new RetryingModel({ name: 'retry-integration', generate: async () => {
    calls++;
    throw new ModelCallError('temporary', { status: 503, retryable: true });
  } }, { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, jitter: 0 });
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot: root, model, maxSteps: 1, storage: new MemoryStorage(), approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE, events: new SilentEventPort(),
  }));
  try {
    await assert.rejects(new Agent(runtime).runTask('respond'));
    assert.equal(calls, 3);
  } finally { await runtime.dispose?.(); await rm(root, { recursive: true, force: true }); }
});
