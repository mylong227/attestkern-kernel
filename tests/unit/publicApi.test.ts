/**
 * 公开入口契约：只经 `src/index.ts` 完成一次 headless 回合。
 *
 * 这个用例是「内核独立存在」的最小证明：没有 CLI / Web / TUI 夹具，只有公开 API。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, API_VERSION, AutoApproval, ConfigFactory, MemoryStorage, MockModel, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
test('公开入口可独立完成一次 headless 回合', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-public-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 4,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    });
    const result = await new Agent(await Runtime.createRuntime(config)).runTask('用一句话介绍自己');
    assert.equal(result.finalText, '任务完成（模拟模型适配器输出）');
    assert.ok(result.steps >= 2, 'MockModel 首步应触发工具调用，至少两步收敛');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('公开 API 版本与导出面符合契约', async () => {
  assert.equal(API_VERSION, '0.1.0');
  const module = await import('../../src/index.ts');
  const runtimeExports = Object.keys(module);
  assert.ok(runtimeExports.length <= 60, `运行时导出 ${runtimeExports.length} 个，超过 60`);
  for (const name of ['Agent', 'Runtime', 'ConfigFactory', 'MockModel', 'MemoryStorage']) {
    assert.ok(name in module, `公开入口缺少 ${name}`);
  }
});
