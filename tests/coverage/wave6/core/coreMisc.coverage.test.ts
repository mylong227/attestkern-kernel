/**
 * 覆盖补测（wave6 / core 小而纯的域）：复杂度分类、规划指令、服务容器、会话聚合、快照文件 IO。
 *
 * 全部纯内存/临时目录（`attestkern-cov-u-` 前缀），不启网络与子进程。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { Container } from '../../../../src/kernel/composition/container.ts';
import { AgentCompactor } from '../../../../src/kernel/composition/agentCompactor.ts';
import { PlanningDirective, TaskComplexityClassifier } from '../../../../src/kernel/core/planning/taskComplexityClassifier.ts';
import { runtimePolicyResolver } from '../../../../src/kernel/config/runtimePolicyResolver.ts';
import { DefaultPromptFragments } from '../../../../src/kernel/config/defaultPromptFragments.ts';
import { Session } from '../../../../src/kernel/core/session/session.ts';
import { snapshotFileIo } from '../../../../src/kernel/adapters/storage/snapshotFileIo.ts';
import { ServiceKeys } from '../../../../src/contracts/ports/composition/serviceKeys.ts';
import { TokenEstimatorCalibrator } from '../../../../src/foundation/tokenEstimatorCalibrator.ts';
const SESSION = 's-wave6-misc';

test('TaskComplexityClassifier：空文本/长文本/多文件/顺序词/列表四类信号各自计分', () => {
  assert.deepEqual(TaskComplexityClassifier.assess('   '), { complex: false, score: 0, reasons: [] });
  const long = TaskComplexityClassifier.assess(`${'实现功能。'.repeat(60)}`);
  assert.equal(long.complex, true);
  assert.equal(long.reasons.length >= 1, true);

  const multi = TaskComplexityClassifier.assess('修改 src/a.ts 与 src/b.ts 的实现');
  assert.equal(multi.score >= 1, true);

  const sequence = TaskComplexityClassifier.assess('先实现 a，然后测试 b，最后修复 c');
  assert.equal(sequence.reasons.length >= 1, true);

  const bullets = TaskComplexityClassifier.assess('任务：\n- 第一项\n- 第二项\n- 第三项');
  assert.equal(bullets.score >= 1, true);
});

test('PlanningDirective：有理由/无理由都生成指令；enabled 随 ATTESTKERN_PLANNING_GUARD 开关', () => {
  const text = PlanningDirective.text({ complex: true, score: 1, reasons: ['涉及多个文件'] });
  assert.match(text, /涉及多个文件/u);
  const fallback = PlanningDirective.text({ complex: true, score: 1, reasons: [] });
  assert.match(fallback, /规划要求/u);

  const previous = process.env.ATTESTKERN_PLANNING_GUARD;
  try {
    delete process.env.ATTESTKERN_PLANNING_GUARD;
    // 阶段4-d-5：core 不再缺省读进程 env——显式注入当前进程快照。
    assert.equal(PlanningDirective.enabled(runtimePolicyResolver.resolve(process.env)), true);
    process.env.ATTESTKERN_PLANNING_GUARD = '0';
    assert.equal(PlanningDirective.enabled(runtimePolicyResolver.resolve(process.env)), false);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_PLANNING_GUARD;
    else process.env.ATTESTKERN_PLANNING_GUARD = previous;
  }
});

test('Container：字符串键与令牌键注册/覆盖/取用；重复注册与未注册都 fail-closed', () => {
  const container = new Container();
  container.register('answer', 42);
  assert.equal(container.get<number>('answer'), 42);
  assert.equal(container.has('answer'), true);
  assert.throws(() => container.register('answer', 1), /服务重复注册/u);
  container.overwrite('answer', 43);
  assert.equal(container.get<number>('answer'), 43);
  assert.throws(() => container.get('missing'), /服务未注册/u);

  const token = { name: 'my-token', __type: '' as unknown };
  container.register(token, { ready: true });
  assert.equal(container.has(token), true);
  assert.deepEqual(container.get<{ readonly ready: boolean }>(token), { ready: true });
  container.overwrite(token, { ready: false });
  assert.equal(container.get<{ readonly ready: boolean }>(token).ready, false);
  // 真实服务令牌（与 Runtime 同一注册表形态）。
  container.register(ServiceKeys.model, { name: 'm' } as never);
  assert.equal(container.has(ServiceKeys.model), true);
});

test('Session：回合计数/租约互斥/关闭 fail-closed/快照', () => {
  const session = new Session(SESSION, 1000);
  assert.equal(session.turns, 0);
  assert.equal(session.running, false);
  assert.equal(session.beginTurn(2000), 1);
  assert.equal(session.lastUsedAt, 2000);
  session.endTurn(3000);
  assert.equal(session.lastUsedAt, 3000);

  const lease = {} as never;
  session.attachTurn(lease);
  assert.equal(session.running, true);
  assert.equal(session.activeLease, lease);
  assert.throws(() => session.attachTurn({} as never), /已有回合在跑/u);
  assert.equal(session.close(), false, '有回合在跑不得关闭');
  assert.equal(session.detachTurn(lease), true);
  assert.equal(session.detachTurn(lease), false, '重复解除幂等');
  assert.equal(session.close(), true);
  assert.equal(session.close(), false, '重复关闭幂等');
  assert.throws(() => session.beginTurn(), /已关闭/u);
  assert.throws(() => session.attachTurn({} as never), /已关闭/u);
  assert.deepEqual(session.snapshot(), {
    id: SESSION,
    turns: 1,
    createdAt: 1000,
    lastUsedAt: 3000,
    closed: true,
    running: false,
  });
});

test('DefaultPromptFragments：当前环境与显式环境都产出片段', () => {
  const current = DefaultPromptFragments.currentEnvironment();
  assert.equal(typeof current.platform, 'string');
  assert.equal(typeof current.shell, 'string');
  assert.equal(DefaultPromptFragments.codingAgent(current).length, 1);
  assert.equal(DefaultPromptFragments.environmentFragment({ platform: 'linux', shell: 'bash' }).length, 1);
});

test('AgentCompactor：原生 token 估算显式开启时挂到压缩器', () => {
  const enabled = AgentCompactor.build(
    {
      config: {
        nativeTokenAccounting: true,
        compactionMaxTokens: 1000,
        compactionKeepRecent: 2,
        compactionDeterministicShrink: false,
        scratchpad: undefined,
        spill: undefined,
      },
      native: { estimateTokens: () => 7 },
      model: { name: 'stub-model' },
    } as never,
    new TokenEstimatorCalibrator(),
  );
  assert.equal(typeof enabled.estimatorOf().estimate('hello'), 'number');
  const disabled = AgentCompactor.build(
    { config: { nativeTokenAccounting: false }, native: undefined, model: { name: 'stub-model' } } as never,
    new TokenEstimatorCalibrator(),
  );
  assert.equal(typeof disabled.estimatorOf().estimate('hello'), 'number');
  assert.equal(typeof AgentCompactor.resolveContextWindow({ model: { name: 'stub-model' } } as never), 'number');
});

test('SnapshotFileIo：写入/读回往返；坏形状拒绝；超上界读前拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-snapshot-'));
  try {
    const path = join(root, 'nested', 'snapshot.json');
    const snapshot = {
      root: '/ws',
      entries: [{ relPath: 'a.ts', content: 'x', encoding: 'utf8', skipped: false, skipReason: 'none' }],
    } as const;
    await snapshotFileIo.writeSnapshotFile(path, snapshot as never);
    assert.deepEqual(await snapshotFileIo.readSnapshotFile(path), snapshot);
    assert.equal(snapshotFileIo.isSnapshot(snapshot), true);
    assert.equal(snapshotFileIo.isSnapshot({ root: '/ws' }), false);

    const bad = join(root, 'bad.json');
    await writeFile(bad, JSON.stringify({ root: 1, entries: [] }), 'utf8');
    await assert.rejects(snapshotFileIo.readSnapshotFile(bad), /无效的工作区文件快照/u);

    const huge = join(root, 'huge.json');
    await writeFile(huge, '{}', 'utf8');
    await truncate(huge, 257 * 1024 * 1024);
    await assert.rejects(snapshotFileIo.readSnapshotFile(huge), /超过读取上界/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
