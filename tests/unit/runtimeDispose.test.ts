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
import { AttestError, AutoApproval, ErrorCode, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort, type ModelPort, type ToolPort } from '../../src/index.ts';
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
    const withoutLsp = await Runtime.createRuntime(config);
    await withoutLsp.dispose?.();
    let shutdowns = 0;
    const lsp = {
      name: 'test-lsp',
      definition: async () => [], references: async () => [], hover: async () => undefined,
      shutdown: async () => { shutdowns += 1; },
    };
    const runtime = await Runtime.createRuntime({ ...config, lsp });
    await Promise.all([runtime.dispose?.(), runtime.dispose?.()]);
    await runtime.dispose?.();
    assert.equal(shutdowns, 1, '重复 dispose 只能关闭一次（幂等）');

    const failingLsp = { ...lsp, shutdown: async () => {
      shutdowns += 1;
      throw new AttestError(ErrorCode.CONFIG_ERROR, '关闭失败');
    } };
    await assert.rejects(Runtime.createRuntime({ ...config, lsp: failingLsp, events: undefined as never }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED && /port.events/u.test(error.message));
    assert.equal(shutdowns, 2, '关闭失败仍保留缺少端口的原始错误');

    const first = await Runtime.createRuntime({
      ...config, ssrfPolicy: { networkEgress: { mode: 'guard', allowedHosts: [] } },
    });
    try {
      await assert.rejects(Runtime.createRuntime({
        ...config, lsp, ssrfPolicy: { networkEgress: { mode: 'guard', allowedHosts: [] } },
      }), /已有 guard/u);
      assert.equal(shutdowns, 3, '启动失败必须关闭本次 LSP，保留已安装的守卫');
    } finally {
      await first.dispose?.();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
