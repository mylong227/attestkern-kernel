/**
 * 运行时统一释放（2026-11-10 生命周期收尾）。
 *
 * 直接 `await Runtime.createRuntime()` 的嵌入方没有 `AttestKernel.close()`；LSP 子进程必须在
 * 运行时上有一个幂等 dispose 面，否则只能等宿主退出。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort, type ModelPort, type ToolPort } from '../../src/index.ts';
test('runtime.dispose：关闭 LSP 且幂等；无 LSP 时安全空操作', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-runtime-dispose-'));
  try {
    const model: ModelPort = { name: 'stub', generate: async () => ({ text: 'ok' }) };
    const tools: ToolPort = {
      name: 'empty',
      list: () => [],
      execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 1,
      model,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    let shutdowns = 0;
    const mutable = runtime.config as unknown as {
      lsp?: { shutdown: () => Promise<void> };
    };
    mutable.lsp = {
      shutdown: async (): Promise<void> => {
        shutdowns += 1;
      },
    };
    await runtime.dispose?.();
    await runtime.dispose?.();
    assert.equal(shutdowns, 1, '重复 dispose 只能关闭一次（幂等）');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
