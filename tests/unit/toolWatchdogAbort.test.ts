/**
 * 看门狗到点必须**取消**在飞工具，而不只是放弃等待。
 *
 * 旧实现超时后仅 clearTimeout + dispose：挂死的 shell/写类工具仍在后台写盘，
 * 模型看到失败会重试 ⇒ 双执行。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { ToolExecutionGuard } from '../../src/kernel/core/loop/toolExecutionGuard.ts';

test('看门狗超时会 abort 工具调用的 signal', async () => {
  let aborted = false;
  const tools: ToolPort = {
    name: 'hanging',
    list: () => [],
    execute: async (_call, context) => {
      await new Promise<never>((_, reject) => {
        const signal = context.signal;
        assert.ok(signal !== undefined, '工具上下文必须带取消信号');
        if (signal.aborted) {
          aborted = true;
          reject(new Error('aborted'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
      return { callId: 'c1', ok: true, output: 'unreachable' };
    },
  };
  const guard = new ToolExecutionGuard(tools, 20);
  await assert.rejects(
    () =>
      guard.execute(
        { id: 'c1', name: 'shell', arguments: { command: 'sleep' } },
        { sessionId: 's', workspaceRoot: '/tmp' },
      ),
    /看门狗|超时/u,
  );
  assert.equal(aborted, true, '超时后工具的 signal 必须已 abort');
});

test('会话已有 signal 时，看门狗仍须把**组合信号**交给工具（2026-12-05 CR P1）', async () => {
  const session = new AbortController();
  let toolSignal: AbortSignal | undefined;
  let aborted = false;
  const tools: ToolPort = {
    name: 'hanging-with-session',
    list: () => [],
    execute: async (_call, context) => {
      toolSignal = context.signal;
      await new Promise<never>((_, reject) => {
        context.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
      return { callId: 'c2', ok: true, output: 'unreachable' };
    },
  };
  const guard = new ToolExecutionGuard(tools, 20);
  await assert.rejects(
    () =>
      guard.execute(
        { id: 'c2', name: 'shell', arguments: { command: 'sleep' } },
        { sessionId: 's', workspaceRoot: '/tmp', signal: session.signal },
      ),
    /看门狗|超时/u,
  );
  assert.equal(aborted, true, '看门狗 aborts 必须到达工具，而不是被上下文原信号吞掉');
  assert.notEqual(toolSignal, session.signal, '工具拿到的是叠加了调用级控制器的组合信号');
});
