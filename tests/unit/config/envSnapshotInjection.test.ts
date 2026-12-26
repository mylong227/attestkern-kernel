/**
 * 阶段2步骤4子项3 判据：进程环境快照由组合根冻结一次注入，core 不再自行冻结 env。
 *
 * - 组合根 `createRuntime` 产出的 `envSnapshot` 是创建时环境的冻结副本；
 * - 运行期真实 process.env 变化不暗改这份快照（可复现输入不回退）；
 * - 直接构造 `AttestRuntime` 且不注入 envSnapshot 的测试夹具仍可工作（Agent 回退当前 env）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AttestKernel, AutoApproval, MemoryStorage, MockModel, PassthroughSandbox, SilentEventPort } from '../../../src/index.ts';
import { configFile } from '../../../src/kernel/config/configFile.ts';
import { ConfigSections } from '../../../src/contracts/ports/config/configSections.ts';
import { ConfigFactory, type AttestConfig } from '../../../src/kernel/config/configFactory.ts';
import { Runtime } from '../../../src/kernel/composition/runtime.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../../src/kernel/config/api/adapterEnvironment.ts';
import { AdapterCombinationGuard } from '../../../src/embed.ts';

const buildConfig = (
  workspaceRoot: string,
  options: Pick<AttestConfig, 'agentIdentity' | 'delegationSigner' | 'longTermMemoryGovernance'> = {},
): ReturnType<typeof ConfigFactory.build> =>
  ConfigFactory.build({
    ...options,
    workspaceRoot,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  });

test('适配器环境只读取当前异步上下文，子进程投影不携带宿主凭据', async () => {
  assert.equal('withSnapshot' in adapterEnvironment, false);
  assert.equal('capture' in adapterEnvironment, false);
  await Promise.all(['first', 'second'].map(home =>
    KernelEnv.withSnapshot({ [ENV.home]: home, PATH: home, PRIVATE_TOKEN: 'private' }, async () => {
      await Promise.resolve();
      assert.equal(adapterEnvironment.raw(ENV.home), home);
      assert.equal(adapterEnvironment.current().PATH, home);
      const child = adapterEnvironment.childProcess();
      assert.equal(child.PATH, home);
      assert.equal(child.PRIVATE_TOKEN, undefined);
    })));
});

test('组合根冻结 env 快照：快照值来自创建时环境，运行期改 process.env 不暗改', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-env-snapshot-'));
  try {
    const previous = process.env[ENV.home];
    let runtime: Awaited<ReturnType<typeof Runtime.createRuntime>> | undefined;
    try {
      await KernelEnv.withSnapshot({ [ENV.home]: 'snapshot-home' }, async () => {
        runtime = await Runtime.createRuntime(buildConfig(root));
      });
      assert.ok(runtime !== undefined);
      const snapshot = runtime.envSnapshot;
      assert.ok(snapshot !== undefined, '组合根须注入 envSnapshot');
      assert.equal(snapshot[ENV.home], 'snapshot-home', '快照取创建时环境');
      assert.equal(Object.isFrozen(snapshot), true, '快照须冻结（不可变）');

      // 运行期改真实 process.env 不暗改已注入的快照。
      process.env[ENV.home] = 'changed-at-runtime';
      assert.equal(runtime.envSnapshot?.[ENV.home], 'snapshot-home');
      await runtime.dispose?.();
    } finally {
      if (previous === undefined) delete process.env[ENV.home];
      else process.env[ENV.home] = previous;
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('真实主回合和委派回合使用同一份启动环境与 HTTP 限额', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-turn-snapshot-'));
  const observed: Array<string | undefined> = [];
  try {
    const env = { [ENV.home]: root, [ENV.review]: 'off', ATTESTKERN_HTTP_MAX_CONNECTIONS: '23' };
    const kernel = await KernelEnv.withSnapshot(env, () => AttestKernel.create({
      workspaceRoot: root,
      receipts: false,
      telemetry: false,
      storage: new MemoryStorage(),
      config: { events: new SilentEventPort(), modelRetry: false },
      model: {
        name: 'observe-startup',
        generate: async () => {
          observed.push(KernelEnv.raw(ENV.home));
          return { text: 'ok' };
        },
      },
    }));
    try {
      env[ENV.home] = 'changed';
      await KernelEnv.withSnapshot({ [ENV.home]: 'another', ATTESTKERN_HTTP_MAX_CONNECTIONS: '55' }, async () => {
        assert.equal(kernel.runtime.host?.limits.httpMaxConnections(), 23);
        await kernel.runTask('Reply with ok.');
        const parentCalls = observed.length;
        assert.ok(parentCalls > 0);
        const result = await kernel.runtime.tools.execute(
          { id: 'delegate', name: 'subagent', arguments: { task: 'Reply with ok.' } },
          { workspaceRoot: root, sessionId: 'parent' },
        );
        assert.ok(result.ok, JSON.stringify(result));
        assert.ok(observed.length > parentCalls);
        assert.ok(observed.every((value) => value === root));
      });
    } finally {
      await kernel.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('分步启动沿用构建配置时的环境，并隔离并发实例', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-env-snapshot-'));
  const start = async (name: string, ms: number): Promise<void> => {
    const env = { [ENV.home]: name, [ENV.loopMaxMs]: String(ms), [ENV.intentPolicy]: 'enforce' };
    const config = KernelEnv.withSnapshot(env, () => buildConfig(root));
    env[ENV.home] = 'changed-after-build';
    const runtime = await KernelEnv.withSnapshot({}, () => Runtime.createRuntime(config));
    try {
      assert.equal(runtime.envSnapshot?.[ENV.home], name);
      assert.equal(runtime.host?.env.raw(ENV.home), name);
      assert.equal(runtime.host?.env.current(), runtime.envSnapshot);
      assert.equal(runtime.flags?.loopMaxMs, ms);
      assert.equal(runtime.intentPolicyMode, 'enforce');
      assert.equal(Object.isFrozen(runtime.flags), true);
      assert.equal(Object.isFrozen(config), true);
      assert.equal(Object.hasOwn(config, 'envSnapshot'), false);
    } finally {
      await runtime.dispose?.();
    }
  };
  try {
    await Promise.all([start('first-home', 111), start('second-home', 222)]);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('组合根 env 快照含完整环境表（继承 process.env 而非仅 ATTESTKERN_*）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-env-snapshot-'));
  try {
    const runtime = await KernelEnv.withSnapshot(
      { PATH: '/probe/path', [ENV.repoMap]: '1' },
      async () => Runtime.createRuntime(buildConfig(root)),
    );
    const snapshot = runtime.envSnapshot;
    assert.ok(snapshot !== undefined);
    assert.equal(snapshot.PATH, '/probe/path', '非 ATTESTKERN_* 的键也须进快照（子进程环境契约需要）');
    assert.equal(snapshot[ENV.repoMap], '1');
    await runtime.dispose?.();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('SDK 启动优先级为显式参数、文件配置、环境、默认值，保留零值与 false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-priority-'));
  try {
    const path = join(root, 'attestkern.json');
    writeFileSync(path, JSON.stringify({ maxSteps: 8 }));
    const file = configFile.load(path);
    const cases = [
      { explicit: 0, file: file.maxSteps, env: 'invalid', expected: 0 },
      { explicit: 3, file: file.maxSteps, env: '13', expected: 3 },
      { explicit: undefined, file: file.maxSteps, env: '13', expected: 8 },
      { explicit: undefined, file: undefined, env: '13', expected: 13 },
      { explicit: undefined, file: undefined, env: ' 1e2 ', expected: 100 },
      { explicit: undefined, file: undefined, env: '  ', expected: 0 },
      { explicit: undefined, file: undefined, env: undefined, expected: 0 },
    ];
    for (const row of cases) {
      const env = { [ENV.maxSteps]: row.env, [ENV.approvalSuspend]: '1', [ENV.nativeTokenAccounting]: '1' };
      const kernel = await KernelEnv.withSnapshot(env, () => AttestKernel.create({
        workspaceRoot: root,
        ...(row.explicit === undefined ? {} : { maxSteps: row.explicit }),
        model: new MockModel(),
        storage: new MemoryStorage(),
        config: {
          ...(row.file === undefined ? {} : { maxSteps: row.file }),
          events: new SilentEventPort(),
          approvalSuspend: false,
          nativeTokenAccounting: false,
          native: false,
          allowWorkspaceSkills: false,
          turnTokenBudget: 0,
        },
        receipts: false,
        telemetry: false,
      }));
      try {
        assert.equal(kernel.config.maxSteps, row.expected);
        assert.equal(kernel.config.auditRecords, true);
        assert.equal(kernel.config.effectJournal, true);
        assert.equal(kernel.config.ctaMode, 'shadow');
        assert.equal(kernel.config.approvalSuspend, false);
        assert.equal(kernel.config.nativeTokenAccounting, false);
        assert.equal(kernel.config.native, false);
        assert.equal(kernel.config.allowWorkspaceSkills, false);
        assert.equal(kernel.config.turnTokenBudget, 0);
      } finally {
        await kernel.close();
      }
    }
    for (const value of ['invalid', '0x20', '-1', '0.5', '9007199254740992']) {
      await assert.rejects(KernelEnv.withSnapshot({ [ENV.maxSteps]: value }, () =>
        AttestKernel.create({ workspaceRoot: root, receipts: false, telemetry: false })),
        value === 'invalid' || value === '0x20' ? /MAX_STEPS/ : /maxSteps/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('每次启动只构造一个默认签发身份和一份配置视图，不同实例互不共享', async () => {
  const root = mkdtempSync(join(tmpdir(), 'config-sections-'));
  try {
    const agentIdentity = { agentRuntimeId: 'config-snapshot' };
    const config = buildConfig(root, { agentIdentity });
    const second = buildConfig(root, { agentIdentity, delegationSigner: config.identity });
    const runtime = await Runtime.createRuntime(config);
    const other = await Runtime.createRuntime(second);
    try {
      assert.ok(config.identity);
      assert.equal(config.delegationSigner, config.identity);
      assert.ok(second.identity);
      assert.notEqual(second.identity, config.identity);
      assert.equal(second.delegationSigner, config.identity);
      assert.equal(config.auditRecords, undefined);
      assert.equal(config.effectJournal, undefined);
      assert.equal(config.ctaMode, undefined);
      const view = ConfigSections.view(config);
      assert.equal(ConfigSections.view(config), view);
      assert.equal(ConfigSections.of(config, 'security'), view.security);
      assert.equal(view.security.delegationSigner, config.identity);
      assert.notEqual(ConfigSections.view(second), view);
      const changed = { ...config, maxSteps: 42 };
      assert.equal(ConfigSections.of(changed, 'tools').maxSteps, 42);
      assert.equal(view.tools.maxSteps, 1);
    } finally {
      await Promise.all([runtime.dispose?.(), other.dispose?.()]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('运行配置默认保留记忆准入保护，独立存储的环境回退不改变主实例', async () => {
  const root = mkdtempSync(join(tmpdir(), 'config-memory-'));
  try {
    const fact = {
      id: 'start', text: 'workspace policy', source: 'tool' as const, importance: 3,
      sessionId: 'config-memory', createdAt: '2026-11-09T00:00:00.000Z',
    };
    for (const governance of [undefined, true, false]) {
      const config = KernelEnv.withSnapshot(
        { [ENV.memoryGovernance]: governance === false ? '1' : '0' },
        () => buildConfig(root, { longTermMemoryGovernance: governance }),
      );
      const runtime = await Runtime.createRuntime(config);
      try {
        config.longTermMemory.remember(fact);
        const stored = config.longTermMemory.get(fact.id);
        assert.ok(stored);
        assert.equal(stored.provenance !== undefined, governance !== false);
        if (governance !== false) {
          assert.throws(() => config.longTermMemory.remember({ ...fact, id: 'copy' }), /MEMORY_REJECTED/);
        }
      } finally {
        await runtime.dispose?.();
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
