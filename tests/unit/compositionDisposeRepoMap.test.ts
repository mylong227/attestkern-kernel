/**
 * 运行时 dispose 的 repo-map 释放（R4/p08-3）。
 *
 * 缺陷：`dispose` 的「上下文释放」步骤写的是 `RepoMapEngineProvider.retain(...)` 并把返回值当释放
 * 动作调完就丢 —— retain 是**获取**语义：
 *   ① 最后一个用户离开时的 `owned.clear(root)` 永不发生（该根语料缓存永不释放）；
 *   ② users 表随每次 dispose +1（长驻宿主反复 create/close 时无界增长）。
 *
 * 判据：dispose 调用的是**装配期取得的那枚释放闭包**（引用计数归零 ⇒ 缓存被清），且幂等。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AutoApproval, MemoryStorage, MockModel, PassthroughSandbox, SilentEventPort } from '../../src/index.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { RepoMapEngineProvider } from '../../src/kernel/context/repoMap/repoMapEngineProvider.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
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

test('R4/p08-3：dispose 释放 repo-map 引用（缓存真正 clear，且幂等）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-dispose-'));
  const retained: { engine: unknown; root: string; released: number }[] = [];
  const originalRetain = RepoMapEngineProvider.retain;
  const engine = RepoMapEngineProvider.engine() as RepoMapContextEngine;
  const originalClear = engine.clear.bind(engine);
  const cleared: string[] = [];
  engine.clear = (root: string): void => {
    cleared.push(root);
    originalClear(root);
  };
  RepoMapEngineProvider.retain = (candidate: unknown, root: string): (() => void) => {
    const release = originalRetain(candidate, root);
    const entry = { engine: candidate, root, released: 0 };
    retained.push(entry);
    return (): void => {
      entry.released += 1;
      release();
    };
  };
  try {
    const runtime = await Runtime.createRuntime(buildConfig(workspaceRoot));
    assert.equal(retained.length, 1, '装配期必须取得一次引用（retain 只在此处出现）');
    assert.ok(runtime.dispose !== undefined, '运行时必须提供 dispose');
    await runtime.dispose();
    assert.equal(retained[0]?.released, 1, 'dispose 必须调用释放闭包（旧实现丢弃返回值）');
    assert.ok(
      cleared.includes(workspaceRoot),
      '引用计数归零 ⇒ 该根语料缓存必须被清（owned.clear(root)）',
    );
    // 幂等：重复 dispose 不得再释放（onceDisposer）。
    await runtime.dispose();
    assert.equal(retained[0]?.released, 1);
  } finally {
    engine.clear = originalClear;
    RepoMapEngineProvider.retain = originalRetain;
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
