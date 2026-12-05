/**
 * 看门狗到点必须**取消**在飞工具，而不只是放弃等待。
 *
 * 旧实现超时后仅 clearTimeout + dispose：挂死的 shell/写类工具仍在后台写盘，
 * 模型看到失败会重试 ⇒ 双执行。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolPort } from '../../src/contracts/ports/tool/tool.ts';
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
