/**
 * 阶段2步骤4子项3 判据：进程环境快照由组合根冻结一次注入，core 不再自行冻结 env。
 *
 * - 组合根 `createRuntime` 产出的 `envSnapshot` 是创建时环境的冻结副本；
 * - 运行期真实 process.env 变化不暗改这份快照（可复现输入不回退）；
 * - 直接构造 `AttestRuntime` 且不注入 envSnapshot 的测试夹具仍可工作（Agent 回退当前 env）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AutoApproval, MemoryStorage, MockModel, PassthroughSandbox, SilentEventPort } from '../../../src/index.ts';
import { ConfigFactory } from '../../../src/kernel/config/configFactory.ts';
import { Runtime } from '../../../src/kernel/composition/runtime.ts';
import { ENV, KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { AdapterCombinationGuard } from '../../../src/embed.ts';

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
