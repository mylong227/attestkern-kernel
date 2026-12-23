import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { AuditEventPayload } from '../../src/receipts.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, type ModelPort } from '../../src/index.ts';

test('生产装配跨两轮共用会话，逐轮重建取消信号与工具预算，保留流式观察和审计主体', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-step-bindings-'));
  const storage = new MemoryStorage();
  const signals: AbortSignal[] = [];
  const observed: string[] = [];
  const order: string[] = [];
  const model: ModelPort = {
    name: 'step-probe',
    generate: async () => assert.fail('注入实时观察端口时应选择流式调用'),
    stream: async (request, callbacks) => {
      assert.ok(request.signal);
      signals.push(request.signal);
      const turn = Math.ceil(signals.length / 2);
      if (signals.length % 2 === 1) {
        return { toolCalls: [{ id: 'call-' + turn, name: 'probe', arguments: {} }] };
      }
      const last = request.messages.filter(message => message.role === 'tool').at(-1);
      assert.ok(last);
      assert.equal(last.toolCallId, 'call-' + turn);
      assert.ok(last.content.includes('saved-' + turn));
      callbacks.onText('answer-' + turn);
      return { text: 'answer-' + turn };
    },
  };
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build({
      workspaceRoot, model, storage, maxSteps: 3,
      auditRecords: true, auditPrincipal: 'step-probe-principal',
      approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      live: {
        name: 'observer',
        onToolInput: () => undefined,
        onTextDelta: (text, id) => { observed.push(String(id) + '/' + text); },
      },
      tools: {
        name: 'test-tools',
        list: () => [{ name: 'probe', description: 'probe', parameters: { type: 'object', properties: {} } }],
        execute: async call => {
          order.push('execute');
          return { callId: call.id, ok: true, output: 'original result of ' + call.id };
        },
      },
    }));
    try {
      const agent = new Agent({
        ...runtime,
        hooks: {
          add: () => undefined,
          pre: async () => { order.push('pre'); },
          post: async () => { order.push('post'); },
        },
        spiller: {
          apply: async (_name, result) => ({ ...result, output: result.callId.replace('call-', 'saved-') }),
        },
      });
      const first = await agent.runTask('first', undefined, undefined, 'two-turns');
      assert.equal(first.finalText, 'answer-1');
      assert.equal(runtime.toolResultBudgetReadout?.latest()?.spilledResults, 1);
      const next = await agent.resume(first.sessionId, 'second');
      assert.equal(next.finalText, 'answer-2');
      assert.equal(runtime.toolResultBudgetReadout?.latest()?.spilledResults, 1);
      assert.equal(runtime.toolResultBudgetReadout?.totals()?.spilledResults, 2);
      assert.equal(signals.length, 4);
      assert.equal(signals[0], signals[1]);
      assert.equal(signals[2], signals[3]);
      assert.notEqual(signals[0], signals[2]);
      assert.deepEqual(observed, ['two-turns/answer-1', 'two-turns/answer-2']);
      assert.deepEqual(order, ['pre', 'execute', 'post', 'pre', 'execute', 'post']);
      const decisions = (await storage.load(first.sessionId))
        .filter(event => event.type === 'audit')
        .map(event => (event.payload as AuditEventPayload).record)
        .filter(record => record.kind === 'decision');
      assert.deepEqual(decisions.map(record => [record.toolCallId, record.principal]), [
        ['call-1', 'step-probe-principal'], ['call-2', 'step-probe-principal'],
      ]);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
