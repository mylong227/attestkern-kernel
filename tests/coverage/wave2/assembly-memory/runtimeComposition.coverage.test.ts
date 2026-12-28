/**
 * 覆盖补测：`composition/runtime.ts`（组合根：容器/门禁/进化/审查/释放器装配）。
 *
 * 用真实的 `ConfigFactory.build` 产出 ResolvedConfig（临时 `attestkern-cov-h-` 工作区 +
 * `KernelEnv.withSnapshot` 注入 `ATTESTKERN_HOME`），再按用例覆盖各条件装配分支。
 * 不启动网络/子进程；进化路径只构造控制器，不跑训练循环。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
  type ResolvedConfig,
  type ToolPort,
} from '../../../../src/index.ts';
import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import type { EvolutionController } from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { SkillRegistryPort } from '../../../../src/contracts/ports/skill/skillRegistryPort.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';
import { HashChainPromotionLedger } from '../../../../src/kernel/governance/hashChainPromotionLedger.ts';
import { EvolutionKernel } from '../../../../src/kernel/evolution/evolutionKernel.ts';
import type { SupervisorPort } from '../../../../src/contracts/ports/runtime/supervisor/supervisorPort.ts';
const stubModel: ModelPort = {
  name: 'stub',
  generate: async () => ({ text: 'ok' }),
};

const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const withTempWorkspace = async (run: (workspaceRoot: string) => Promise<void>): Promise<void> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-cov-h-'));
  try {
    const attestHome = join(workspaceRoot, 'attestkern-home');
    await KernelEnv.withSnapshot({ [ENV.home]: attestHome }, () => run(workspaceRoot));
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
};

const configOf = (workspaceRoot: string, overrides: Partial<ResolvedConfig> = {}): ResolvedConfig => {
  const built = ConfigFactory.build({
    workspaceRoot,
    maxSteps: 1,
    model: stubModel,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools: emptyTools,
  });
  return { ...built, ...overrides } as ResolvedConfig;
};

const skillOf = (name: string): Skill => ({
  name,
  description: `${name} desc`,
  instructions: `${name} instructions`,
});

test('createRuntime：默认装配（无 supervisor / 无 rbac / 无进化）+ 释放器幂等', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    const config = configOf(workspaceRoot);
    const runtime = await Runtime.createRuntime(config);
    try {
      assert.equal(runtime.config, config);
      assert.equal(runtime.model, config.model);
      assert.equal(runtime.sandbox, config.sandbox);
      assert.equal(runtime.approvals, config.approvals);
      assert.ok(runtime.gate !== undefined);
      assert.ok(runtime.verificationRunner !== undefined);
      assert.ok(runtime.toolResourceGate !== undefined);
      assert.ok(runtime.supervisor !== undefined, '缺省必须构造生产级 SupervisorKernel');
      assert.ok(runtime.reviewer !== undefined, '缺省注入独立审查器');
      assert.equal(runtime.workflowMemory, undefined, 'selfVerify 关闭时不装配 workflow memory');
      assert.equal(runtime.evolution, undefined);
      assert.equal(runtime.attachmentSpiller, undefined);
      assert.ok(runtime.dispose !== undefined);
      await runtime.dispose();
      await runtime.dispose();
    } finally {
      await runtime.dispose?.();
    }
  });
});

test('createRuntime：显式 supervisor / selfVerify / attachmentSpiller / native 覆盖', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    const supervisor = { name: 'fake-supervisor' } as unknown as SupervisorPort;
    const attachmentSpiller = { spill: async () => 'spilled' } as unknown as ResolvedConfig['attachmentSpiller'];
    const config = configOf(workspaceRoot, {
      supervisor,
      selfVerify: { enabled: true, command: 'node -e 0' },
      attachmentSpiller,
      native: true,
      planMode: true,
    } as Partial<ResolvedConfig>);
    const runtime = await Runtime.createRuntime(config as ResolvedConfig & { supervisor?: SupervisorPort });
    try {
      assert.equal(runtime.supervisor, supervisor);
      assert.ok(runtime.workflowMemory !== undefined, 'selfVerify 开启时装配 workflow memory');
      assert.equal(runtime.attachmentSpiller, attachmentSpiller);
      assert.equal(runtime.config.planMode, true);
    } finally {
      await runtime.dispose?.();
    }
  });
});

test('createRuntime：ATTESTKERN_REVIEW=off / 0 时关闭独立审查器', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    const config = configOf(workspaceRoot);
    for (const value of ['off', '0']) {
      const runtime = await KernelEnv.withSnapshot({ [ENV.review]: value }, async () =>
        await Runtime.createRuntime(config),
      );
      assert.equal(runtime.reviewer, undefined, `ATTESTKERN_REVIEW=${value} 应关闭审查器`);
    }
  });
});

test('createRuntime：RBAC 启用（含/不含自定义 roles）时构造角色门禁', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    const withBuiltinRoles = await Runtime.createRuntime(
      configOf(workspaceRoot, { rbac: { enabled: true, role: 'admin' } }),
    );
    assert.ok(withBuiltinRoles.gate !== undefined);

    const withCustomRoles = await Runtime.createRuntime(
      configOf(workspaceRoot, {
        rbac: {
          enabled: true,
          role: 'auditor',
          roles: { auditor: { allow: ['*'], mutating: false } },
        },
      }),
    );
    assert.ok(withCustomRoles.gate !== undefined);
    try {
      const gate = withCustomRoles.gate;
      assert.equal(await gate.gate({ id: 'call-h', name: 'read_file', arguments: {} }, 's'), undefined);
      const denial = await gate.gate({ id: 'write-h', name: 'write_file', arguments: {} }, 's');
      assert.equal(denial?.ok, false);
    } finally {
      await withCustomRoles.dispose?.();
      await withBuiltinRoles.dispose?.();
    }
  });
});

test('createRuntime：evolution 注入优先于未启用的 RLVR；启用后走控制器/Kernel 两条路', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    const injected = { name: 'injected-evolution' } as unknown as EvolutionController;
    const fallback = await Runtime.createRuntime(configOf(workspaceRoot, { evolution: injected }));
    assert.equal(fallback.evolution, injected, '未启用 RLVR 时必须回退注入的控制器');

    const rlvr = await Runtime.createRuntime(
      configOf(workspaceRoot, { evolutionRlvr: { enabled: true }, evolution: injected }),
    );
    assert.ok(rlvr.evolution !== undefined);
    assert.notEqual(rlvr.evolution, injected, '启用 RLVR 后必须替换注入值');

    const kernel = await Runtime.createRuntime(
      configOf(workspaceRoot, {
        evolutionRlvr: { enabled: true, kernel: true, ledgerDir: 'ledger-h', autoRun: true },
        evolution: injected,
      }),
    );
    assert.ok(kernel.evolution !== undefined);
    assert.notEqual(kernel.evolution, injected);

    // 启用但技能注册表不在位 ⇒ 仍回退注入值（fail-closed）。
    const withoutRegistry = await Runtime.createRuntime(
      configOf(workspaceRoot, {
        evolutionRlvr: { enabled: true, kernel: true },
        evolution: injected,
        skillRegistry: undefined,
      } as unknown as Partial<ResolvedConfig>),
    );
    assert.equal(withoutRegistry.evolution, injected);
  });
});

test('createRuntime：lsp 注入时 dispose 只关闭一次（幂等）', async () => {
  await withTempWorkspace(async (workspaceRoot) => {
    let shutdowns = 0;
    const config = configOf(workspaceRoot, {
      lsp: {
        name: 'fake-lsp',
        shutdown: async () => {
          shutdowns += 1;
        },
      } as unknown as ResolvedConfig['lsp'],
    });
    const runtime = await Runtime.createRuntime(config);
    await runtime.dispose?.();
    await runtime.dispose?.();
    assert.equal(shutdowns, 1);
  });
});

test('回滚技能快照时恢复已有和缺失的技能，移除新增技能', async () => {
  const replaced: string[] = [];
  const removed: string[] = [];
  const current = [skillOf('alpha'), skillOf('stale')];
  const registry: SkillRegistryPort = {
    register: () => undefined,
    replace: (skill) => {
      replaced.push(skill.name);
    },
    remove: (name) => {
      removed.push(name);
      return true;
    },
    list: () => current,
    match: () => [],
    selectForPrompt: () => [],
    rankForPrompt: () => [],
    get: () => undefined,
    render: () => '',
    composeByTwist: (a, b) => ({ ...a, ...b, moire: { parentA: a.name, parentB: b.name } } as never),
  };
  await withTempWorkspace(async (workspaceRoot) => {
    const ledgerDir = 'ledger-restore';
    const ledger = new HashChainPromotionLedger({ dir: join(workspaceRoot, ledgerDir) });
    const seq = ledger.snapshotBefore([skillOf('alpha'), skillOf('beta')]);
    const runtime = await Runtime.createRuntime(configOf(workspaceRoot, {
      skillRegistry: registry,
      evolutionRlvr: { enabled: true, kernel: true, ledgerDir },
    }));
    try {
      assert.ok(runtime.evolution instanceof EvolutionKernel);
      runtime.evolution.rollback(seq);
    } finally {
      await runtime.dispose?.();
    }
  });
  assert.deepEqual(replaced, ['alpha', 'beta']);
  assert.deepEqual(removed, ['stale']);
});
