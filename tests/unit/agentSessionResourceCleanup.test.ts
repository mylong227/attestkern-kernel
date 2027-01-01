/**
 * Agent 会话资源在「登记后、进 try 前」抛错时也必须回收（2026-11-10 内存审计回归）。
 *
 * `sessions.open()` 会登记三处进程级资源（liveEventSources / rewind / running），而
 * `AgentStepAssembler.assemble` 会调用注入端口（`completionGateFactory` 等）。旧实现把 open + build
 * 放在 try 之外 ⇒ 端口抛错时三处登记永不注销：会话永久「已有回合在跑」（不能再 resume），
 * 且 liveEventSources 的闭包钉住整份事件数组。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { TurnCompletionGateFactory } from '../../src/kernel/adapters/tool/verify/turnCompletionGateFactory.ts';
import { ReceiptObservingEventPort } from '../../src/kernel/bootstrap/attestKernelEventPorts/receiptObservingEventPort.ts';
import { TaskError } from '../../src/kernel/bootstrap/taskError.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort, type ModelPort, type ToolPort } from '../../src/index.ts';
/** 最小模型：总是回一句文本。 */
const model: ModelPort = {
  name: 'stub',
  generate: async () => ({ text: 'done' }),
};

/** 最小工具面：没有任何工具。 */
const tools: ToolPort = {
  name: 'empty-tools',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

test('兼容运行时缺少环境快照时仍可只读预览，缺失检查点不创建会话', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-preview-'));
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build({
      workspaceRoot, maxSteps: 2, model, tools, storage: new MemoryStorage(), events: new SilentEventPort(),
    }));
    try {
      for (const host of [runtime.host, undefined]) {
        const agent = new Agent({ ...runtime, host, envSnapshot: undefined });
        await assert.rejects(agent.previewRollback('preview-empty', 'missing'), /检查点/u);
        assert.deepEqual(agent.runningSessionIds(), []);
        assert.deepEqual(agent.reservedSessionIds(), []);
        assert.deepEqual(await runtime.storage.load('preview-empty'), []);
      }
    } finally { await runtime.dispose?.(); }
  } finally { rmSync(workspaceRoot, { recursive: true, force: true }); }
});

test('completionGateFactory 抛错后：在跑登记释放，同一会话可再次 resume', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-agent-cleanup-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 3,
      model,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const factory = vi.spyOn(TurnCompletionGateFactory, 'of').mockImplementationOnce(() => {
      throw new Error('gate boom');
    });
    const agent = new Agent(runtime);
    await assert.rejects(
      () => agent.runTask('第一次会失败', undefined, undefined, 'sess-cleanup'),
      /gate boom/u,
    );
    assert.deepEqual(agent.runningSessionIds(), [], '失败出口必须释放在跑登记');

    // 登记若泄漏，resume 会因「该会话已有回合在跑」直接抛错。
    factory.mockRestore();
    const resumed = await agent.resume('sess-cleanup', '第二次应当成功');
    assert.equal(resumed.finalText, 'done');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('回合计量端口拒绝后不重复入账，释放运行登记并保留原始失败', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-readout-failure-'));
  const failure = new Error('readout rejected');
  let records = 0;
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build({
      workspaceRoot, maxSteps: 2, model, tools, storage: new MemoryStorage(), events: new SilentEventPort(),
    }));
    try {
      const metered = {
        ...runtime,
        contextCacheReadout: {
          record: () => { records++; throw failure; },
          latest: () => undefined,
          totals: () => undefined,
        },
      };
      const agent = new Agent(metered);
      await assert.rejects(agent.runTask('first', undefined, undefined, 'readout'), error => error === failure);
      assert.equal(records, 1);
      assert.deepEqual(agent.runningSessionIds(), []);
      assert.deepEqual(agent.reservedSessionIds(), []);
      const task = new Agent(metered, undefined, {
        turnFailure: (cause, partial) => new TaskError(cause, partial.sessionId, partial),
      });
      await assert.rejects(task.runTask('second', undefined, undefined, 'readout-task'), error => {
        assert.ok(error instanceof TaskError && error.cause === failure);
        assert.equal(error.partial?.sessionId, 'readout-task');
        assert.equal(error.partial?.finalText, 'done');
        assert.equal(error.partial?.persisted, true);
        return true;
      });
      assert.equal(records, 2);
      assert.deepEqual(task.runningSessionIds(), []);
      assert.deepEqual(task.reservedSessionIds(), []);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('必需观察者同步拒绝时，已执行的工具仍按调用顺序成对保存，回合不再继续', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-receipt-pairs-'));
  const storage = new MemoryStorage();
  const failure = new Error('observer rejected');
  let steps = 0;
  const events = new ReceiptObservingEventPort(new SilentEventPort(), {
    observe: event => { if (event.type === 'tool_call') throw failure; },
    flush: async () => undefined,
  });
  const calls = ['first', 'second'].map(id => ({ id, name: 'probe', arguments: { id } }));
  const executed: string[] = [];
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build({
      workspaceRoot, maxSteps: 3, storage, events,
      model: { name: 'probe', generate: async () => ++steps === 1 ? { toolCalls: calls } : { text: 'done' } },
      tools: {
        name: 'probe',
        list: () => [{ name: 'probe', description: 'probe', parameters: { type: 'object', properties: {} } }],
        execute: async call => {
          executed.push(call.id);
          return { callId: call.id, ok: true, output: call.id };
        },
      },
      approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    }));
    try {
      const agent = new Agent(runtime);
      await assert.rejects(agent.runTask('probe', undefined, undefined, 'audit-pairs'),
        error => error instanceof Error && error.cause === failure);
      assert.deepEqual(agent.runningSessionIds(), []);
      assert.equal(steps, 1);
      assert.deepEqual(executed.sort(), ['first', 'second']);
      const pairs = (await storage.load('audit-pairs')).filter(e => e.type === 'tool_call' || e.type === 'tool_result');
      assert.deepEqual(pairs.map(({ type, payload }) => {
        assert.ok(payload && typeof payload === 'object' && 'callId' in payload);
        return [type, payload.callId];
      }), [
        ['tool_call', 'first'], ['tool_result', 'first'], ['tool_call', 'second'], ['tool_result', 'second'],
      ]);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('回执落链拒绝穿过回合收尾，释放登记后同会话可以恢复', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-receipt-cleanup-'));
  const failure = new Error('receipt rejected');
  let first = true;
  const events = new ReceiptObservingEventPort(new SilentEventPort(), {
    observe: () => undefined,
    flush: async () => {
      if (!first) return;
      first = false;
      throw failure;
    },
  });
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build({
      workspaceRoot, maxSteps: 3, model, tools, events, storage: new MemoryStorage(),
    }));
    try {
      const agent = new Agent(runtime);
      await assert.rejects(agent.runTask('first', undefined, undefined, 'audit-fail'),
        error => error instanceof Error && error.cause === failure);
      assert.deepEqual(agent.runningSessionIds(), []);
      assert.equal((await agent.resume('audit-fail', 'next')).finalText, 'done');
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('同名会话只在自身续跑时复用验证失败记录，独立运行实例仍有一次修复机会', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-gate-isolation-'));
  const start = async () => Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot, maxSteps: 3, model, tools, storage: new MemoryStorage(), events: new SilentEventPort(),
  }));
  const sessionId = 'same-session';
  const completionGateFactory = () => ({
    kind: 'status' as const,
    verify: async () => 'verification failed on line 12',
  });
  try {
    const first = await start();
    try {
      const a = new Agent({ ...first, completionGateFactory });
      const initial = await a.runTask('first', undefined, undefined, sessionId);
      assert.equal(initial.steps, 2);
      const second = await start();
      try {
        const b = new Agent({ ...second, completionGateFactory });
        const independent = await b.runTask('independent', undefined, undefined, sessionId);
        assert.equal(independent.steps, 2);
        const repeated = await a.resume(sessionId, 'repeat');
        assert.equal(repeated.steps, 1);
        assert.equal(repeated.verificationState, 'failed');
      } finally {
        await second.dispose?.();
      }
    } finally {
      await first.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
