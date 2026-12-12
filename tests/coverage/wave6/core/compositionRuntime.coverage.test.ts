/**
 * 覆盖补测（wave6 / 组合根）：`composition/runtime.ts` 的可达边角——
 *  - `completionGateFactory` 接线（core 只认端口；组合根在此实现）；
 *  - Kernel 进化路径的晋升台账不可用 ⇒ 告警后按「无台账」降级装配（fail-closed 不阻断启动）。
 *
 * 进化晋升回调（onPromote）需要真实 verify 子进程产出绿样本才会触发，本文件**不伪造**：
 * 该两段列为不可达，交由具备子进程能力的集成测试覆盖。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { Runtime } from '../../../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import type { ResolvedConfig } from '../../../../src/contracts/ports/config/resolvedConfig.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

/** ConfigFactory 产出的最小配置（临时工作区）。 */
const configOf = (workspaceRoot: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig => {
  const built = ConfigFactory.build({
    workspaceRoot,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: { name: 'empty', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
  });
  return { ...built, ...overrides } as ResolvedConfig;
};

test('Runtime.completionGateFactory：selfVerify 关闭 ⇒ 返回 undefined（端口接线可达）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-runtime-gate-'));
  try {
    const runtime = await Runtime.createRuntime(configOf(workspace));
    const gate = (runtime.completionGateFactory as (input: unknown) => unknown)({
      tools: {},
      selfVerify: undefined,
      workspaceRoot: workspace,
    } as never);
    assert.equal(gate, undefined);
    await runtime.dispose?.();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Runtime.createRuntime：台账路径非法（含 NUL）⇒ 构造抛错被捕获，按无台账降级', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-runtime-ledger-nul-'));
  try {
    const config = configOf(workspace, {
      evolutionRlvr: { enabled: true, kernel: true, ledgerDir: 'bad\u0000dir' },
    });
    const runtime = await Runtime.createRuntime(config);
    try {
      assert.ok(runtime.evolution !== undefined);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Runtime.createRuntime：进化台账路径被文件占位 ⇒ 捕获后降级（不阻断启动）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-runtime-ledger-'));
  try {
    // 让 `<ws>/.attestkern/evolution` 是文件而非目录：台账构造器 mkdir 失败 ⇒ 走 catch。
    await mkdir(join(workspace, '.attestkern'), { recursive: true });
    await writeFile(join(workspace, '.attestkern', 'evolution'), 'not-a-dir', 'utf8');
    const config = configOf(workspace, {
      evolutionRlvr: { enabled: true, kernel: true, ledgerDir: '.attestkern/evolution' },
    });
    const runtime = await Runtime.createRuntime(config);
    try {
      assert.ok(runtime.evolution !== undefined, '台账不可用也必须装配 Kernel（无台账 = 不晋升）');
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('CR3：工作区快照端口由组合根注入（检查点文件侧恢复不再永远 NOT_CONFIGURED）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-runtime-snapshot-'));
  try {
    const runtime = await Runtime.createRuntime(configOf(workspace));
    assert.equal(typeof runtime.workspaceSnapshot?.restore, 'function', '组合根必须注入文件快照端口');
    await runtime.dispose?.();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
