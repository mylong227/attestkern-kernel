/**
 * 看门狗超时必须摘掉会话 AbortSignal 上的监听器（2026-11-10 句柄泄漏审计回归）。
 *
 * 旧实现只在工具 promise **落定**时移除监听器；而超时分支不会让挂死的 promise 落定
 * （工具可能永不返回）⇒ 每个被判死的工具都在会话级 signal 上留下一份监听器 + 闭包
 * （resolve/reject、ToolContext、结果链），长会话反复挂死会持续累积。
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'vitest';

import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { ToolExecutionGuard } from '../../src/kernel/core/loop/toolExecutionGuard.ts';

test('看门狗超时后 abort 监听器被移除（0 个残留）', async () => {
  const tools: ToolPort = {
    name: 'hang-tools',
    list: () => [],
    execute: () => new Promise(() => undefined),
  };
  const guard = new ToolExecutionGuard(tools, 20);
  const controller = new AbortController();
  const context = {
    sessionId: 'sess-watchdog',
    workspaceRoot: process.cwd(),
    signal: controller.signal,
  };
  const listenersBefore = getEventListeners(controller.signal, 'abort').length;
  await assert.rejects(() =>
    guard.execute({ id: 'call-1', name: 'hang', arguments: {} }, context),
  );
  assert.equal(
    getEventListeners(controller.signal, 'abort').length,
    listenersBefore,
    '超时分支必须与工具落定分支一样摘掉 abort 监听器',
  );
});
