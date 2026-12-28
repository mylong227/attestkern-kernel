/**
 * 运行时 dispose 的 repo-map 释放（R4/p08-3）。
 *
 * 历史缺陷：`dispose` 的「上下文释放」步骤曾把 `retain(...)` 当释放动作调完就丢——
 * retain 是**获取**语义：最后一个用户离开时的 `clear(root)` 永不发生，且 users 表随
 * 每次 dispose +1。判据：dispose 调用装配期取得的那枚释放闭包（引用计数归零 ⇒ 缓存被清），且幂等。
 *
 * 阶段2步骤2：静态 `RepoMapEngineProvider` 已改为 `RepoMapEnginePool` 实例 + 具名共享池。
 * 本文件不再写静态字段、不调用 reset：引用计数用独立池验证，装配链用实例方法 spy 观察。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { AutoApproval, MemoryStorage, MockModel, PassthroughSandbox, SilentEventPort } from '../../src/index.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { EgressProxyLauncher } from '../../src/kernel/adapters/sandbox/egressProxyLauncher.ts';
import { NativeBackend } from '../../src/kernel/native/nativeBackend.ts';
import { RepoMapEnginePool, sharedRepoMapEnginePool } from '../../src/kernel/context/repoMap/repoMapEnginePool.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';

const buildConfig = (workspaceRoot: string): ReturnType<typeof ConfigFactory.build> =>
  ConfigFactory.build({
    workspaceRoot,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  });

test('两个运行实例共用引擎和工作区时，前台读取各自遵守启动时的 TTL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-repo-map-ttl-'));
  const pool = new RepoMapEnginePool();
  const engine = pool.engine();
  const start = (ttlMs: string) => KernelEnv.withSnapshot(
    { ...KernelEnv.current(), [ENV.repoMapTtlMs]: ttlMs },
    () => Runtime.createRuntime({ ...buildConfig(root), repoMapContext: engine }),
  );
  try {
    writeFileSync(join(root, 'a.ts'), 'export const a = 1;');
    const [long, zero] = await Promise.all([start('60000'), start('0')]);
    try {
      const options = { workspaceRoot: root, engine };
      const cached = long.repoMapInjectorFactory?.create(options);
      const refresh = zero.repoMapInjectorFactory?.create(options);
      assert.ok(cached && refresh);
      assert.equal(await cached.build([], '修改 a.ts'), null);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const hits = () => engine.cacheStats()['CorpusIndexCache']?.hits;
      assert.equal(hits(), 0);
      await cached.build([], '修改 a.ts');
      assert.equal(hits(), 1);
      await refresh.build([], '修改 a.ts');
      assert.equal(hits(), 1);
      await cached.build([], '修改 a.ts');
      assert.equal(hits(), 2);
    } finally {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await Promise.all([long.dispose?.(), zero.dispose?.()]);
    }
  } finally {
    engine.clear();
    rmSync(root, { recursive: true, force: true });
  }
});

test('运行时区分外部代理与自管代理，环境端口只保留有效整数', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-proxy-'));
  const launch = vi.spyOn(EgressProxyLauncher, 'launch');
  const native = vi.spyOn(NativeBackend, 'tryCreate').mockImplementation((ledgerFor) => {
    assert.ok(ledgerFor?.(root));
    return undefined;
  });
  try {
    const base = KernelEnv.withSnapshot({}, () => buildConfig(root));
    const external = { mode: 'proxy' as const, proxyPort: 12345, proxyToken: 'a'.repeat(64), allowedHosts: [] };
    const runtime = await Runtime.createRuntime({
      ...base, native: true, ssrfPolicy: { ...base.ssrfPolicy, networkEgress: external },
    });
    await runtime.dispose?.();
    assert.equal(launch.mock.calls.length, 0);
    assert.equal(native.mock.calls.length, 1);
    await KernelEnv.withSnapshot({
      [ENV.egressProxy]: '1', [ENV.egressAllowPorts]: '80,bad,0,70000,443', [ENV.egressAllowHosts]: 'local.test',
    }, async () => {
      // 先前构建的实例不受新环境影响。新启动的实例按本次环境过滤端口。
      const previous = await Runtime.createRuntime(base);
      await previous.dispose?.();
      assert.equal(launch.mock.calls.length, 0);
      const implicit = await Runtime.createRuntime(buildConfig(root));
      assert.deepEqual(launch.mock.calls[0]?.[0].allowedPorts, [80, 443]);
      assert.deepEqual(launch.mock.calls[0]?.[0].allowedHosts, ['local.test']);
      await implicit.dispose?.();
      const blocked = { mode: 'blocked' as const, allowedHosts: ['local.test'], allowedPorts: [8080] };
      const config = { ...buildConfig(root), ssrfPolicy: { ...base.ssrfPolicy, networkEgress: blocked } };
      const explicit = await Runtime.createRuntime(config);
      assert.deepEqual(launch.mock.calls[1]?.[0].allowedHosts, []);
      assert.deepEqual(launch.mock.calls[1]?.[0].allowedPorts, [8080]);
      const proxy = (await launch.mock.results[1]?.value).proxy;
      assert.equal(Reflect.get(blocked, 'proxyPort'), proxy.port);
      assert.equal(Reflect.get(blocked, 'proxyToken'), proxy.token);
      await Runtime.stopEgressProxy();
      await explicit.dispose?.();
      const owned = buildConfig(root);
      const save = vi.spyOn(owned.storage, 'save').mockRejectedValueOnce(new Error('ledger unavailable'));
      const managed = await Runtime.createRuntime({
        ...owned, ssrfPolicy: { ...owned.ssrfPolicy, networkEgress: { allowedHosts: ['own.test'] } },
      });
      try {
        const policy = launch.mock.calls[2]?.[0];
        assert.deepEqual(policy?.allowedHosts, ['own.test']);
        policy?.onEgress?.({ host: 'other.test', decision: 'deny', sentBytes: 0, receivedBytes: 0 });
        await assert.rejects(Runtime.stopEgressProxy(), /ledger unavailable/u);
        assert.equal(save.mock.calls.length, 1);
      } finally {
        save.mockRestore();
        await managed.dispose?.();
      }
    });
  } finally {
    launch.mockRestore();
    native.mockRestore();
    await Runtime.stopEgressProxy();
    rmSync(root, { recursive: true, force: true });
  }
});

test('角色策略区分已登记的宿主工具与未知工具', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-tools-'));
  try {
    const config = buildConfig(root);
    const runtime = await Runtime.createRuntime({
      ...config, rbac: { enabled: true, role: 'admin' },
      tools: {
        name: 'fixture', list: () => [{ name: 'host_tool', description: 'host', parameters: { type: 'object', properties: {} } }],
        execute: async (call) => ({ callId: call.id, ok: true }),
      },
    });
    try {
      const call = { name: 'host_tool', id: '1', arguments: {} };
      assert.equal(await runtime.gate.gate(call, 's'), undefined);
      const denial = await runtime.gate.gate({ ...call, name: 'unknown_tool' }, 's');
      assert.equal(denial?.ok, false);
      assert.match(denial?.error ?? '', /unknown_tool/u);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('守卫释放时保留宿主后来设置的 fetch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-guard-'));
  const original = globalThis.fetch;
  const hostFetch = original.bind(globalThis);
  try {
    const base = buildConfig(root);
    const runtime = await Runtime.createRuntime({
      ...base, ssrfPolicy: { ...base.ssrfPolicy, networkEgress: { mode: 'guard', allowedHosts: [] } },
      authZenEvaluator: { decide: async () => { throw new Error('offline'); } },
    });
    assert.notEqual(globalThis.fetch, original);
    globalThis.fetch = hostFetch;
    Runtime.stopFetchGuard();
    assert.equal(globalThis.fetch, hostFetch);
    await runtime.dispose?.();
  } finally {
    Runtime.stopFetchGuard();
    globalThis.fetch = original;
    rmSync(root, { recursive: true, force: true });
  }
});

test('共享池按 root 引用计数，最后一个使用者释放才清理；独立池引擎互相隔离', () => {
  const pool = new RepoMapEnginePool();
  const engine = pool.engine();
  const cleared: string[] = [];
  const original = engine.clear;
  const root = 'shared-repo';
  const other = new RepoMapEnginePool();
  const otherEngine = other.engine();
  const otherOriginal = otherEngine.clear;
  try {
    engine.clear = (key) => { assert.ok(key); cleared.push(key); };
    const first = pool.retain(engine, root);
    const second = pool.retain(engine, root);
    first();
    first();
    assert.deepEqual(cleared, []);
    second();
    assert.deepEqual(cleared, [root]);

    // 隔离：另一池持有不同引擎，且本池对「非本池引擎」的 retain 是 no-op。
    assert.notEqual(otherEngine, engine);
    let foreignCleared = false;
    otherEngine.clear = () => { foreignCleared = true; };
    const foreignRelease = pool.retain(otherEngine, root);
    foreignRelease();
    assert.equal(foreignCleared, false);
  } finally {
    engine.clear = original;
    otherEngine.clear = otherOriginal;
  }
});

test('R4/p08-3：dispose 释放 repo-map 引用（缓存真正 clear，且幂等）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-dispose-'));
  const pool = sharedRepoMapEnginePool;
  const engine = pool.engine();
  const originalClear = engine.clear.bind(engine);
  const cleared: string[] = [];
  engine.clear = (root: string): void => {
    cleared.push(root);
    originalClear(root);
  };
  const retained: { released: number }[] = [];
  const originalRetain = pool.retain.bind(pool);
  const retainSpy = vi.spyOn(pool, 'retain').mockImplementation((candidate, root) => {
    const release = originalRetain(candidate, root);
    const entry = { released: 0 };
    retained.push(entry);
    return (): void => {
      entry.released += 1;
      release();
    };
  });
  try {
    const runtime = await Runtime.createRuntime(buildConfig(workspaceRoot));
    assert.equal(retained.length, 1, '装配期必须取得一次引用（retain 只在此处出现）');
    assert.ok(runtime.dispose !== undefined, '运行时必须提供 dispose');
    await runtime.dispose();
    assert.equal(retained[0]?.released, 1, 'dispose 必须调用释放闭包（旧实现丢弃返回值）');
    assert.ok(
      cleared.includes(workspaceRoot),
      '引用计数归零 ⇒ 该根语料缓存必须被清（pool.clear(root)）',
    );
    // 幂等：重复 dispose 不得再释放（onceDisposer）。
    await runtime.dispose();
    assert.equal(retained[0]?.released, 1);
  } finally {
    engine.clear = originalClear;
    retainSpy.mockRestore();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('R4/p08-3：未配置 repo-map 时 retain 为 no-op，dispose 不失败', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-dispose-off-'));
  try {
    const config = buildConfig(workspaceRoot);
    const runtime = await Runtime.createRuntime({
      ...config,
      repoMapContext: undefined,
    } as unknown as typeof config);
    assert.ok(runtime.dispose !== undefined);
    await runtime.dispose();
    await runtime.dispose();
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
