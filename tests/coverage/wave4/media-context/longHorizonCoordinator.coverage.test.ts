/**
 * 覆盖补测：`src/kernel/core/longHorizonCoordinator.ts`（长时程回合接线）。
 *
 * 覆盖点：显式开关 / 复杂度自动判定、开场 ensure 失败早退、同会话复用记录与 primer 注入、
 * 收尾的三条进度分支（未配置验证命令 / 回合取消 / 真实验证通过、失败、超时、执行器异常）、
 * 完成闸门包装、功能清单读取、显式 slug 合法与非法两种来源。
 *
 * 协议本体用真实实现写到临时目录（前缀 `attestkern-cov-o-`），不带任何网络或子进程。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import {
  LongHorizonCoordinator,
  type LongHorizonCoordinatorOptions,
} from '../../../../src/kernel/autonomy/longHorizonCoordinator.ts';
import type { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from '../../../../src/contracts/ports/runtime/testCommandRunner.ts';
import type { TestRunOutcome } from '../../../../src/contracts/ports/runtime/testRunOutcome.ts';
import { PreCompletionChecklist } from '../../../../src/kernel/autonomy/preCompletionChecklist.ts';

const roots: string[] = [];

const tempDir = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-o-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 环境对象（ProcessEnv 结构）。 */
const envOf = (values: Record<string, string>): NodeJS.ProcessEnv => values as NodeJS.ProcessEnv;

/** 会话事件替身。 */
const eventOf = (type: string, payload: Record<string, unknown>): SessionEvent =>
  ({ id: `${type}-1`, type, sessionId: 'sess', timestamp: '2026-12-06T00:00:00.000Z', payload }) as unknown as SessionEvent;

/** 记录器替身：只提供 coordinator 用到的两个面。 */
class FakeRecorder {
  public readonly systems: string[] = [];
  public events: readonly SessionEvent[] = [];
  public failEvents = false;

  public system(text: string): void {
    this.systems.push(text);
  }

  public eventsSinceTurnStart(): readonly SessionEvent[] {
    if (this.failEvents) throw new Error('events exploded');
    return this.events;
  }
}

/** 受控验证执行器替身。 */
class FakeRunner {
  public readonly calls: { command: string; cwd: string }[] = [];
  public outcome: TestRunOutcome = { exitCode: 0, output: '', timedOut: false };
  public throwOnRun = false;

  public async run(command: string, cwd: string): Promise<TestRunOutcome> {
    this.calls.push({ command, cwd });
    if (this.throwOnRun) throw new Error('runner exploded');
    return this.outcome;
  }
}

/** 组装协调器。 */
const coordinatorOf = (options: {
  readonly root: string;
  readonly env?: Record<string, string> | undefined;
  readonly runner?: FakeRunner | undefined;
  readonly sandbox?: SandboxPort | undefined;
}): LongHorizonCoordinator => {
  const deps: LongHorizonCoordinatorOptions = {
    workspaceRoot: options.root,
    env: envOf(options.env ?? {}),
    now: () => 1_700_000_000_000,
    ...(options.runner === undefined
      ? {}
      : { verificationRunner: options.runner as unknown as TestCommandRunner }),
    ...(options.sandbox === undefined ? {} : { sandbox: options.sandbox }),
  };
  return new LongHorizonCoordinator(deps);
};

/** 记录器转真实类型。 */
const recorderOf = (fake: FakeRecorder): SessionRecorder => fake as unknown as SessionRecorder;

/** 读某任务目录下的进度文件。 */
const progressOf = (root: string, slug: string): string =>
  readFileSync(join(root, '.attestkern', 'tasks', slug, 'progress.md'), 'utf8');

test('enabled：显式 1 / 0 优先，未设置时按任务复杂度判定', () => {
  assert.equal(LongHorizonCoordinator.enabled('简单问题', envOf({ ATTESTKERN_LONG_HORIZON: '1' })), true);
  assert.equal(LongHorizonCoordinator.enabled('多步任务', envOf({ ATTESTKERN_LONG_HORIZON: '0' })), false);
  assert.equal(LongHorizonCoordinator.enabled('简单问题', envOf({})), false);
  const complex = ['请实现以下功能：', '- 修改 a.ts', '- 修改 b.ts', '- 最后跑测试'].join('\n');
  assert.equal(LongHorizonCoordinator.enabled(complex, envOf({})), true);
});

test('begin：显式开启时 ensure 状态件并注入 primer，同会话复用同一条记录', () => {
  const root = tempDir();
  const coordinator = coordinatorOf({
    root,
    env: {
      ATTESTKERN_LONG_HORIZON: '1',
      ATTESTKERN_LONG_HORIZON_TASK: 'explicit-task',
      ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test',
    },
  });
  const recorder = new FakeRecorder();
  assert.equal(coordinator.begin('请实现登录页\n- 改按钮颜色\n- 补测试', recorderOf(recorder), 'sess-1'), true);
  assert.equal(recorder.systems.length, 1);
  assert.match(recorder.systems[0] ?? '', /explicit-task/u);
  assert.match(recorder.systems[0] ?? '', /npm test/u);
  assert.ok(existsSync(join(root, '.attestkern', 'tasks', 'explicit-task', 'features.json')));
  assert.ok(coordinator.featuresOf('sess-1').length >= 2);

  assert.equal(coordinator.begin('再次进入', recorderOf(recorder), 'sess-1'), true);
  assert.equal(recorder.systems.length, 2, '同会话再次开场仍会补 primer');
});

test('begin：未启用 / ensure 失败都返回 false 且不注入 primer', () => {
  const root = tempDir();
  const disabled = coordinatorOf({ root, env: { ATTESTKERN_LONG_HORIZON: '0' } });
  const recorder = new FakeRecorder();
  assert.equal(disabled.begin('简单问题', recorderOf(recorder), 'sess-2'), false);
  assert.equal(recorder.systems.length, 0);

  const brokenRoot = join(root, 'not-a-dir');
  writeFileSync(brokenRoot, 'x');
  const broken = coordinatorOf({ root: brokenRoot, env: { ATTESTKERN_LONG_HORIZON: '1' } });
  assert.equal(broken.begin('请实现功能', recorderOf(recorder), 'sess-3'), false);
  assert.equal(recorder.systems.length, 0);
});

test('begin：非法显式 slug 回落会话派生 slug，非法 slug 只用派生值', () => {
  const root = tempDir();
  const coordinator = coordinatorOf({
    root,
    env: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_TASK: 'BAD SLUG', ATTESTKERN_LONG_HORIZON_VERIFY: '  ' },
  });
  const recorder = new FakeRecorder();
  assert.equal(coordinator.begin('任务', recorderOf(recorder), 'Sess_x'), true);
  assert.ok(existsSync(join(root, '.attestkern', 'tasks', 'sess-sess-x', 'features.json')));
  assert.match(recorder.systems[0] ?? '', /验证: 未配置/u);
});

test('finish：未配置验证命令 ⇒ 记录 skipped 与本回合工具失败', async () => {
  const root = tempDir();
  const coordinator = coordinatorOf({
    root,
    env: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_TASK: 'finish-task' },
  });
  const recorder = new FakeRecorder();
  coordinator.begin('请实现并测试\n- 改代码', recorderOf(recorder), 'sess-finish');
  recorder.events = [
    eventOf('tool_call', { callId: 'c1', name: 'shell' }),
    eventOf('tool_result', { callId: 'c1', ok: false }),
  ];
  await coordinator.finish('sess-finish', recorderOf(recorder));
  const progress = progressOf(root, 'finish-task');
  assert.match(progress, /工具失败: 1（shell）/u);
  assert.match(progress, /验证: skipped/u);
  assert.match(progress, /未配置 verifyCommand/u);

  await coordinator.finish('sess-finish', recorderOf(recorder));
  assert.equal(coordinator.featuresOf('sess-finish').length, 0, '记录已删除，重复收尾是 no-op');
});

test('finish：回合被取消 ⇒ 进度注明取消，不执行验证', async () => {
  const root = tempDir();
  const runner = new FakeRunner();
  const coordinator = coordinatorOf({
    root,
    env: {
      ATTESTKERN_LONG_HORIZON: '1',
      ATTESTKERN_LONG_HORIZON_TASK: 'cancel-task',
      ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test',
    },
    runner,
  });
  const recorder = new FakeRecorder();
  coordinator.begin('任务', recorderOf(recorder), 'sess-cancel');
  const controller = new AbortController();
  controller.abort();
  await coordinator.finish('sess-cancel', recorderOf(recorder), controller.signal);
  assert.equal(runner.calls.length, 0);
  assert.match(progressOf(root, 'cancel-task'), /验证: skipped（回合已取消）/u);
});

test('finish：验证通过 / 失败 / 超时三种结论都如实写入进度', async () => {
  const root = tempDir();
  const runner = new FakeRunner();
  const coordinator = coordinatorOf({
    root,
    env: {
      ATTESTKERN_LONG_HORIZON: '1',
      ATTESTKERN_LONG_HORIZON_TASK: 'verify-task',
      ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test',
    },
    runner,
  });
  const recorder = new FakeRecorder();

  coordinator.begin('任务', recorderOf(recorder), 'sess-pass');
  runner.outcome = { exitCode: 0, output: 'ok', timedOut: false };
  await coordinator.finish('sess-pass', recorderOf(recorder));
  assert.match(progressOf(root, 'verify-task'), /验证: passed（exit=0）/u);

  coordinator.begin('任务', recorderOf(recorder), 'sess-fail');
  runner.outcome = { exitCode: 1, output: 'fail', timedOut: false };
  await coordinator.finish('sess-fail', recorderOf(recorder));
  assert.match(progressOf(root, 'verify-task'), /验证: failed（exit=1）/u);

  coordinator.begin('任务', recorderOf(recorder), 'sess-timeout');
  runner.outcome = { exitCode: null, output: '', timedOut: true };
  await coordinator.finish('sess-timeout', recorderOf(recorder));
  assert.match(progressOf(root, 'verify-task'), /验证: failed（超时）/u);
});

test('finish：验证执行器异常 / 沙箱拒绝 ⇒ 记录 skipped 与可读原因', async () => {
  const root = tempDir();
  const runner = new FakeRunner();
  runner.throwOnRun = true;
  const coordinator = coordinatorOf({
    root,
    env: {
      ATTESTKERN_LONG_HORIZON: '1',
      ATTESTKERN_LONG_HORIZON_TASK: 'error-task',
      ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test',
    },
    runner,
  });
  const recorder = new FakeRecorder();
  coordinator.begin('任务', recorderOf(recorder), 'sess-error');
  await coordinator.finish('sess-error', recorderOf(recorder));
  assert.match(progressOf(root, 'error-task'), /验证: skipped（runner exploded）/u);

  const deniedRoot = tempDir();
  const denied = coordinatorOf({
    root: deniedRoot,
    env: {
      ATTESTKERN_LONG_HORIZON: '1',
      ATTESTKERN_LONG_HORIZON_TASK: 'denied-task',
      ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test',
    },
    runner,
    sandbox: {
      name: 'deny-all',
      check: async () => ({ allowed: false, reason: '命令被策略拒绝', category: 'dangerous-command' }),
    } as unknown as SandboxPort,
  });
  const deniedRecorder = new FakeRecorder();
  denied.begin('任务', recorderOf(deniedRecorder), 'sess-denied');
  await denied.finish('sess-denied', recorderOf(deniedRecorder));
  assert.match(progressOf(deniedRoot, 'denied-task'), /验证命令被沙箱拒绝：命令被策略拒绝/u);
});

test('finish：进度写盘/读取异常被吞掉（进度是增强，不掩盖回合异常）', async () => {
  const root = tempDir();
  const coordinator = coordinatorOf({
    root,
    env: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_TASK: 'swallow-task' },
  });
  const recorder = new FakeRecorder();
  coordinator.begin('任务', recorderOf(recorder), 'sess-swallow');
  recorder.failEvents = true;
  await coordinator.finish('sess-swallow', recorderOf(recorder));
  assert.equal(coordinator.checklistFor('sess-swallow'), undefined, '记录仍应被清掉');
});

test('显式传进程环境表时走该表与挂钟缺省；exitCode=null 的验证结论按 exit=null 记录', async () => {
  const root = tempDir();
  const previous = process.env.ATTESTKERN_LONG_HORIZON;
  const previousVerify = process.env.ATTESTKERN_LONG_HORIZON_VERIFY;
  process.env.ATTESTKERN_LONG_HORIZON = '1';
  process.env.ATTESTKERN_LONG_HORIZON_VERIFY = 'npm test';
  try {
    const runner = new FakeRunner();
    runner.outcome = { exitCode: null, output: '', timedOut: false };
    const coordinator = new LongHorizonCoordinator({
      workspaceRoot: root,
      verificationRunner: runner as unknown as TestCommandRunner,
      // 阶段4-d-5：env 必填（core 不再缺省读进程 env）；本测显式传进程表验证缺省挂钟。
      env: process.env,
    });
    const recorder = new FakeRecorder();
    assert.equal(coordinator.begin('任务', recorderOf(recorder), 'sess-defaults'), true);
    await coordinator.finish('sess-defaults', recorderOf(recorder));
    assert.match(progressOf(root, 'sess-sess-defaults'), /验证: failed（exit=null）/u);
  } finally {
    if (previous === undefined) delete process.env.ATTESTKERN_LONG_HORIZON;
    else process.env.ATTESTKERN_LONG_HORIZON = previous;
    if (previousVerify === undefined) delete process.env.ATTESTKERN_LONG_HORIZON_VERIFY;
    else process.env.ATTESTKERN_LONG_HORIZON_VERIFY = previousVerify;
  }
});

test('checklistFor：未启用原样返回，启用后包一层完成闸门', async () => {
  const root = tempDir();
  const coordinator = coordinatorOf({
    root,
    env: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_TASK: 'gate-task' },
  });
  assert.equal(coordinator.checklistFor('sess-none'), undefined);
  const recorder = new FakeRecorder();
  coordinator.begin('任务', recorderOf(recorder), 'sess-gate');
  const gate = coordinator.checklistFor('sess-gate');
  assert.ok(gate instanceof PreCompletionChecklist);
  const lastFailure = (): string => 'failure';
  const withInner = coordinator.checklistFor('sess-gate', gate, lastFailure);
  assert.ok(withInner instanceof PreCompletionChecklist);
});
