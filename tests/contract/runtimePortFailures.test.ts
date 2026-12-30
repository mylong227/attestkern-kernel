import { TrustedCommandSandbox } from '../fixtures/trustedCommandSandbox.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'vitest';
import {
  AttestError, AttestKernel, ErrorCode, MemoryStorage, PolicySandbox, RuleApproval, SilentEventPort,
  type ApprovalPort, type ModelPort, type SandboxPort, type ToolPort,
} from '../../src/index.ts';

const withHost = async (model: ModelPort, use: (kernel: AttestKernel) => Promise<void>, ports?: {
  readonly approvals: ApprovalPort;
  readonly sandbox: SandboxPort;
  readonly tools: ToolPort;
}): Promise<void> => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'runtime-ports-'));
  try {
    const kernel = await AttestKernel.create({
      workspaceRoot, model, storage: new MemoryStorage(), maxSteps: 3,
      approvals: ports?.approvals,
      minimumIsolation: TrustedCommandSandbox.policy,
      sandbox: new TrustedCommandSandbox(ports?.sandbox ?? new PolicySandbox({ workspaceRoot }), workspaceRoot),
      config: { events: new SilentEventPort(), tools: ports?.tools, toolCallTimeoutMs: 50 },
      telemetry: false, receipts: false,
    });
    try {
      await use(kernel);
    } finally {
      await kernel.close();
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
};

const requestOnce = (): ModelPort => {
  let requested = false;
  return {
    name: 'port-probe',
    generate: async () => {
      if (requested) return { text: 'finished' };
      requested = true;
      return { toolCalls: [{ id: 'probe', name: 'shell', arguments: { command: 'echo probe' } }] };
    },
  };
};

const probeTool = (execute: ToolPort['execute']): ToolPort => ({
  name: 'recorder',
  list: () => [{ name: 'shell', description: '记录调用', parameters: { type: 'object', properties: {} } }],
  execute,
});

test('审批或沙箱端口不可用时，不执行工具并为请求补一条失败结果', async () => {
  for (const failure of ['approval', 'sandbox']) {
    let attempts = 0;
    let executions = 0;
    const unavailable = (): Promise<never> => {
      attempts += 1;
      return Promise.reject(new AttestError(ErrorCode.CONFIG_ERROR, 'port offline'));
    };
    await withHost(requestOnce(), async (kernel) => {
      const result = await kernel.runTask('检查失效的端口');
      assert.equal(attempts, 1, failure);
      assert.equal(executions, 0, failure);
      const results = result.events.filter((event) => event.type === 'tool_result');
      assert.equal(results.length, 1);
      assert.partialDeepStrictEqual(results[0]?.payload, { callId: 'probe', ok: false, errorCode: 'policy-denial' });
      assert.equal(result.finalText, 'finished');
    }, {
      approvals: failure === 'approval'
        ? { name: 'offline', permitsEverything: false, decide: unavailable }
        : new RuleApproval({ rules: [{ toolName: 'shell', decision: 'allow' }] }),
      sandbox: { name: 'probe', check: failure === 'sandbox' ? unavailable : async () => ({ allowed: true }) },
      tools: probeTool(async ({ id }) => {
        executions += 1;
        return { callId: id, ok: true };
      }),
    });
  }
});

test('工具超时中止在途执行，模型收到一条带 timeout 的结果后仍可收尾', async () => {
  const signals: AbortSignal[] = [];
  await withHost(requestOnce(), async (kernel) => {
    const result = await kernel.runTask('检查工具超时');
    assert.equal(signals.length, 1);
    assert.equal(signals[0]?.aborted, true);
    const results = result.events.filter((event) => event.type === 'tool_result');
    assert.equal(results.length, 1);
    assert.partialDeepStrictEqual(results[0]?.payload, { callId: 'probe', ok: false, errorCode: 'timeout' });
    assert.equal(result.finalText, 'finished');
  }, {
    approvals: new RuleApproval({ rules: [{ toolName: 'shell', decision: 'allow' }] }),
    sandbox: { name: 'probe', check: async () => ({ allowed: true }) },
    tools: probeTool(async ({ id }, { signal }) => {
      assert.ok(signal);
      signals.push(signal);
      await delay(3000, undefined, { signal });
      return { callId: id, ok: true };
    }),
  });
});

test('宿主取消只中止对应模型请求，另一个运行实例仍可完成', async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const pending: ModelPort = {
    name: 'waiting',
    generate: async ({ signal }) => {
      assert.ok(signal);
      started.resolve(signal);
      await delay(5000, undefined, { signal });
      return { text: 'expired' };
    },
  };
  await withHost(pending, async (first) => {
    await withHost({ name: 'ready', generate: async () => ({ text: 'ready' }) }, async (second) => {
      const run = first.runTask('等待取消');
      const signal = await Promise.race([started.promise, run.then(() => assert.fail('未调用模型'))]);
      const other = second.runTask('独立运行');
      first.cancel('user');
      const [, completed] = await Promise.all([assert.rejects(run, { name: 'CancelledError', reason: 'user' }), other]);
      assert.equal(signal.aborted, true);
      assert.equal(completed.finalText, 'ready');
    });
  });
});
