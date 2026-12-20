/**
 * 阶段4-d-7 组合根装配分支判据：
 *  - cacheGuard.hitRateFloor 有/无 ⇒ 命中率坍塌观测器构造与否（cacheWatchOf 双分支）；
 *  - 策略快照构建端口缺失 ⇒ core 在 openSession 处 NOT_CONFIGURED fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} from '../../src/index.ts';

const modelOf = (): ModelPort => ({
  name: 'scripted-4d7',
  generate: async (): Promise<ModelOutput> => ({ text: '完成' }),
});

const baseConfigOf = (workspaceRoot: string) => ({
  workspaceRoot,
  maxSteps: 2,
  model: modelOf(),
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  approvals: new AutoApproval(),
  sandbox: new PassthroughSandbox(),
  riskAcknowledgement: 'unsafe-adapter-combination' as const,
});

test('cacheGuard.hitRateFloor 有/无：从用户配置经 build 透传到组合根观测器（端到端接线判据）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-4d7-cachewatch-'));
  try {
    // 不直接覆盖 ResolvedConfig：必须走 ConfigFactory.build，才能抓住「声明未接线」同型事故。
    const guarded = await Runtime.createRuntime(
      ConfigFactory.build({
        ...baseConfigOf(root),
        contextPolicy: { cacheGuard: { hitRateFloor: 0.5 } },
      }),
    );
    assert.ok(guarded.cacheHitRateWatch !== undefined, '用户配置门限应经 build 透传并构造观测器');

    const unguarded = await Runtime.createRuntime(ConfigFactory.build(baseConfigOf(root)));
    assert.equal(unguarded.cacheHitRateWatch, undefined, '无门限不构造观测器（观测关闭）');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ConfigFactory.build 透传 contextPolicy：门限进 ResolvedConfig 顶层字段', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-4d7-policypass-'));
  try {
    const resolved = ConfigFactory.build({
      ...baseConfigOf(root),
      contextPolicy: { cacheGuard: { hitRateFloor: 0.5 } },
    });
    assert.deepEqual(resolved.contextPolicy, { cacheGuard: { hitRateFloor: 0.5 } });
    assert.equal(ConfigFactory.build(baseConfigOf(root)).contextPolicy, undefined, '未配置时不虚构策略段');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('策略快照构建端口缺失：openSession 处 NOT_CONFIGURED fail-closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-4d7-nobuilder-'));
  try {
    const runtime = await Runtime.createRuntime(ConfigFactory.build(baseConfigOf(root)));
    // 模拟测试夹具/嵌入方构造 runtime 时漏注入该端口——必须 fail-closed，不得臆造快照。
    const broken = { ...runtime, policySnapshotBuilder: undefined };
    const agent = new Agent(broken);
    await assert.rejects(
      () => agent.runTask('触发策略快照构建'),
      (error: unknown) =>
        error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
