/**
 * 覆盖补测（wave6 / 调度与副作用门面）：
 *  - `core/loop/toolScheduler.ts`：并行批/写类屏障、异常转 failed、取消穿透、
 *    自定义 parallelCapable、maxParallel 下限、调度遗漏兜底；
 *  - `core/effects/effectExecutor.ts`：无沙箱直接记录、拒绝抛 EffectDeniedError、
 *    命令/多文件写入门面、onDecision 与 logger 两条记录路径。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolScheduler } from '../../../../src/kernel/core/loop/toolScheduler.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { ApprovalSuspendedError } from '../../../../src/kernel/core/approvalSuspendedError.ts';
import { PendingRequestFactory } from '../../../../src/kernel/core/pendingRequestFactory.ts';
import { EffectExecutor } from '../../../../src/kernel/core/effects/effectExecutor.ts';
import { EffectDeniedError } from '../../../../src/kernel/core/effects/effectExecutor.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import type { EffectDecisionRecord } from '../../../../src/kernel/core/effects/effectExecutor.ts';

const callOf = (id: string, name: string): ToolCall => ({ id, name, arguments: {} });
const okOf = (call: ToolCall): ToolResult => ({ callId: call.id, ok: true, output: call.name });

test('ToolScheduler：读读并行、写类屏障、结果保 model-order', async () => {
  const scheduler = new ToolScheduler({ maxParallel: 2 });
  const order: string[] = [];
  const calls = [callOf('1', 'read_file'), callOf('2', 'grep'), callOf('3', 'write_file'), callOf('4', 'list_dir')];
  const results = await scheduler.run(calls, async (call) => {
    order.push(`start:${call.id}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
    order.push(`end:${call.id}`);
    return okOf(call);
  });
  assert.deepEqual(results.map((entry) => entry.call.id), ['1', '2', '3', '4']);
  assert.equal(results.every((entry) => entry.result.ok), true);
  // 写类之前并行批必须已排空（3 的 start 在 1/2 的 end 之后）。
  assert.ok(order.indexOf('start:3') > order.indexOf('end:1'));
  assert.ok(order.indexOf('start:3') > order.indexOf('end:2'));
});

test('ToolScheduler：单工具抛异常转 failed 不连累同批；取消异常穿透', async () => {
  const scheduler = new ToolScheduler({ maxParallel: 2 });
  const calls = [callOf('1', 'read_file'), callOf('2', 'grep')];
  const results = await scheduler.run(calls, async (call) => {
    if (call.id === '1') throw new Error('读失败');
    return okOf(call);
  });
  assert.equal(results[0]?.result.ok, false);
  assert.match(String(results[0]?.result.error), /读失败/u);
  assert.equal(results[1]?.result.ok, true);

  const cancelled = new AbortController();
  cancelled.abort('user');
  await assert.rejects(
    scheduler.run(calls, async (call) => okOf(call), cancelled.signal),
    (error: unknown) => CancelledError.is(error),
  );
});

test('ToolScheduler：自定义 parallelCapable 与 maxParallel 下限；取消后不再派发新调用', async () => {
  const scheduler = new ToolScheduler({ maxParallel: 0, parallelCapable: (name) => name === 'custom' });
  const calls = [callOf('1', 'custom'), callOf('2', 'custom'), callOf('3', 'other')];
  let executed = 0;
  const results = await scheduler.run(calls, async (call) => {
    executed += 1;
    return okOf(call);
  });
  assert.equal(executed, 3);
  assert.deepEqual(results.map((entry) => entry.call.id), ['1', '2', '3']);

  const controller = new AbortController();
  controller.abort('shutdown');
  let started = 0;
  await assert.rejects(
    scheduler.run(calls, async (call) => {
      started += 1;
      return okOf(call);
    }, controller.signal),
    (error: unknown) => CancelledError.is(error),
  );
  assert.equal(started, 0);
});

test('EffectExecutor：无沙箱拒绝并记录；拒绝抛 EffectDeniedError；命令/多文件写入门面', async () => {
  const records: EffectDecisionRecord[] = [];
  const noSandbox = new EffectExecutor({ onDecision: (record) => records.push(record) });
  await assert.rejects(noSandbox.approve({ kind: 'file_write', target: 'a.ts', purpose: 'write' }), EffectDeniedError);
  assert.equal(records[0]?.allowed, false);

  const denying = new EffectExecutor({
    sandbox: {
      name: 'deny',
      check: async () => ({ allowed: false, reason: '越界', category: 'path' }),
    } as never,
    onDecision: (record) => records.push(record),
  });
  await assert.rejects(
    denying.approve({ kind: 'command', target: 'rm -rf /', purpose: 'clean' }),
    (error: unknown) => error instanceof EffectDeniedError,
  );
  assert.equal(records.at(-1)?.allowed, false);

  const ordered: string[] = [];
  const executor = new EffectExecutor({
    sandbox: {
      name: 'spy',
      check: async (action: { readonly kind: string; readonly target: string }) => {
        ordered.push(`${action.kind}:${action.target}`);
        return { allowed: true };
      },
    } as never,
  });
  const commandValue = await executor.runCommand(
    { kind: 'command', target: 'npm test', purpose: 'verify' },
    async () => 42,
  );
  assert.equal(commandValue, 42);
  assert.deepEqual(ordered[0], 'command:npm test');

  ordered.length = 0;
  const writeValue = await executor.writeFiles(
    ['a.ts', 'b.ts'],
    'apply patch',
    async () => 'written',
    'sess-1',
  );
  assert.equal(writeValue, 'written');
  assert.deepEqual(ordered, ['file_write:a.ts', 'file_write:b.ts']);
});

test('ToolScheduler：并行批内多个审批同时挂起 ⇒ 合并全部 pendingRequests', async () => {
  const scheduler = new ToolScheduler({ maxParallel: 2, parallelCapable: () => true });
  const calls = [callOf('1', 'read_a'), callOf('2', 'read_b')];
  await assert.rejects(
    scheduler.run(calls, async (call) => {
      throw new ApprovalSuspendedError(
        PendingRequestFactory.approval({
          requestId: call.id,
          toolName: call.name,
          target: call.name,
          args: {},
        }),
      );
    }),
    (error: unknown) => {
      assert.ok(ApprovalSuspendedError.is(error));
      const suspended = error as ApprovalSuspendedError;
      assert.equal(suspended.pendingRequests.length, 2, '两个挂起项的 resumeToken 都不得丢失');
      assert.deepEqual(
        suspended.pendingRequests.map((pending) => pending.requestId).sort(),
        ['1', '2'],
      );
      return true;
    },
  );
});
