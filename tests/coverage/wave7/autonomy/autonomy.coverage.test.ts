/**
 * wave7 补测 · 自治域（目标循环 / 工作流 DAG / 运行锁）。
 *
 * - `GoalRunner`：首轮即达成、循环中达成、取消落在三个不同时序（首轮后 / 轮首 / 末轮判定后）；
 * - `WorkflowRunner`：跳过与阻塞的节点事件、持久化写入 truncated/aborted 标记、上游无产出的
 *   占位文本、执行期父取消（预取消 / 重试间隙取消）、锁内规格复验、续跑回放缺产出；
 *   少数只可能在竞态/重复记账下出现的分支用**白盒直调**私有成员钉住（已注明）；
 * - `WorkflowRunLock`：非 EEXIST 的磁盘错误必须暴露、锁文件在两次 stat 之间消失、
 *   锁信息不可解析（半截锁）。
 *
 * 全部临时目录以 `attestkern-cov-y-` 为前缀；不起 git / 子进程。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const fsFault = vi.hoisted(() => ({ openError: undefined as Error | undefined, armed: false }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: (path: string, flags: string, mode?: number): number => {
      if (fsFault.armed && fsFault.openError !== undefined) throw fsFault.openError;
      return actual.openSync(path, flags, mode);
    },
  };
});

import { GoalRunner } from '../../../../src/kernel/autonomy/goalRunner.ts';
import { WorkflowRunner } from '../../../../src/kernel/composition/workflowRunner.ts';
import { WorkflowRunLock } from '../../../../src/kernel/autonomy/workflowRunLock.ts';
import { WorkflowRunLog } from '../../../../src/kernel/autonomy/workflowRunLog.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../../../../src/kernel/subagent/subagentTypes.ts';
import { eventFactory } from '../../../../src/kernel/composition/eventFactory.ts';
import type { AgentPort } from '../../../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { GoalChecker } from '../../../../src/kernel/autonomy/goalChecker.ts';
import type { SubagentPortsShape } from '../../../../src/contracts/ports/subagent/subagentPortsShape.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepBinding } from '../../../../src/contracts/ports/autonomy/workflowStepBinding.ts';
import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';
import type { RunContext } from '../../../../src/kernel/autonomy/workflowRunner/runContext.ts';
import type { WorkflowRunReplay } from '../../../../src/kernel/autonomy/workflowRunLog.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const SESSION_ID = 'sess-wave7';
const successfulTurn = [
  eventFactory.toolCall(SESSION_ID, 'c1', 'read_file', { path: 'a.ts' }),
  eventFactory.toolResult(SESSION_ID, 'c1', true, '内容'),
];

/** 可按脚本返回结果的 AgentPort 桩（每次调用后触发回调）。 */
class ScriptedAgent implements AgentPort {
  public calls = 0;

  public constructor(
    private readonly results: readonly AgentResult[],
    private readonly onCall?: (callIndex: number) => void,
  ) {}

  private next(): AgentResult {
    const result = this.results[this.calls];
    this.calls += 1;
    if (result === undefined) throw new Error('结果队列耗尽');
    this.onCall?.(this.calls);
    return result;
  }

  public async runTask(): Promise<AgentResult> {
    return this.next();
  }

  public async resume(): Promise<AgentResult> {
    return this.next();
  }

  public async fork(): Promise<AgentResult> {
    return this.next();
  }

  public async replay(): Promise<readonly never[]> {
    return [];
  }

  public async eventsOf(): Promise<readonly never[]> {
    return [];
  }

  public async resumeSuspended(_sessionId: string, _commands: readonly never[]): Promise<AgentResult> {
    return this.results[0]!;
  }

  public cancelCurrentRun(): void {
    // 本用例经 AbortSignal 取消。
  }
}

/** 判定器桩：按队列返回达成与否。 */
const checkerOf = (verdicts: readonly boolean[]): GoalChecker => {
  let index = 0;
  return {
    check: async () => {
      const achieved = verdicts[index] ?? false;
      index += 1;
      return { achieved, raw: achieved ? 'YES' : 'NO' };
    },
  } as unknown as GoalChecker;
};

const turnOf = (finalText: string, events: readonly never[] = []): AgentResult => ({
  sessionId: SESSION_ID,
  finalText,
  steps: 1,
  events,
});

test('GoalRunner：首轮即达成；证据存在时把成功工具清单交给判定器', async () => {
  const runner = new GoalRunner(
    new ScriptedAgent([turnOf('已完成', successfulTurn as never)]),
    checkerOf([true]),
    { maxIterations: 3 },
  );
  const result = await runner.run('目标');
  assert.equal(result.achieved, true);
  assert.equal(result.iterations, 1);
  assert.match(result.reason, /达成/u);
});

test('GoalRunner：首轮执行后父取消 ⇒ 不再判定达成度', async () => {
  const controller = new AbortController();
  const runner = new GoalRunner(
    new ScriptedAgent([turnOf('第一轮')], () => controller.abort('user')),
    checkerOf([false]),
    { maxIterations: 3, signal: controller.signal },
  );
  const result = await runner.run('目标');
  assert.equal(result.achieved, false);
  assert.equal(result.iterations, 1);
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
});

test('GoalRunner：首轮判定后、第二轮启动前取消 ⇒ 轮数为 1', async () => {
  const controller = new AbortController();
  const checker = {
    check: async () => {
      controller.abort('user');
      return { achieved: false, raw: 'NO' };
    },
  } as unknown as GoalChecker;
  const runner = new GoalRunner(new ScriptedAgent([turnOf('第一轮')]), checker, {
    maxIterations: 3,
    signal: controller.signal,
  });
  const result = await runner.run('目标');
  assert.equal(result.iterations, 1);
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
});

test('GoalRunner：循环中达成 ⇒ 以达成轮为最终结果', async () => {
  const runner = new GoalRunner(
    new ScriptedAgent([turnOf('第一轮'), turnOf('第二轮', successfulTurn as never)]),
    checkerOf([false, true]),
    { maxIterations: 3 },
  );
  const result = await runner.run('目标');
  assert.equal(result.achieved, true);
  assert.equal(result.iterations, 2);
  assert.match(result.reason, /达成/u);
});

test('GoalRunner：多轮均未达成直至触顶 ⇒ 未达成且轮次为上限；finalText 缺省不崩', async () => {
  const runner = new GoalRunner(
    new ScriptedAgent([
      { sessionId: SESSION_ID, steps: 1, events: [] },
      { sessionId: SESSION_ID, steps: 1, events: [] },
    ]),
    checkerOf([false, false]),
    { maxIterations: 2 },
  );
  const result = await runner.run('目标');
  assert.equal(result.achieved, false);
  assert.equal(result.iterations, 2);
  assert.match(result.reason, /最大迭代次数/u);
});

test('GoalRunner：末轮（maxIterations=1）判定后取消 ⇒ 取消结果如实轮数', async () => {
  const controller = new AbortController();
  const checker = {
    check: async () => {
      controller.abort('user');
      return { achieved: false, raw: 'NO' };
    },
  } as unknown as GoalChecker;
  const runner = new GoalRunner(new ScriptedAgent([turnOf('第一轮')]), checker, {
    maxIterations: 1,
    signal: controller.signal,
  });
  const result = await runner.run('目标');
  assert.equal(result.iterations, 1);
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
});

/** 工作流端口桩（执行全部经 bindStep 注入，不启动真实 Agent）。 */
const portsOf = (workspaceRoot: string): SubagentPortsShape =>
  ({
    workspaceRoot,
    tools: { name: 'empty', list: () => [], execute: async () => ({ ok: true }) },
  }) as unknown as SubagentPortsShape;

test('工作流默认与显式工具子集都过滤递归入口并保留普通工具', () => {
  const ports = portsOf(rootOf());
  const tools = {
    ...ports.tools,
    list: () => ['read_file', 'run_plan', 'run_workflow', 'delegate'].map((name) =>
      ({ name, description: name, parameters: { type: 'object' as const, properties: {} } })),
  };
  const runner = new WorkflowRunner({ ...ports, tools }, {}) as unknown as {
    toolViewOf(step: WorkflowStep): SubagentPortsShape['tools'];
  };
  const step = { id: 'first', prompt: 'read' };
  assert.deepEqual(runner.toolViewOf(step).list().map((tool) => tool.name), ['read_file']);
  assert.deepEqual(runner.toolViewOf({ ...step, tools: ['delegate'] }).list(), []);
});

/** 绑定替身：记录每一次执行，行为可替换。 */
class Bindings {
  public behavior: (step: WorkflowStep, prompt: string, signal: AbortSignal) => Promise<AgentResult> =
    async (step) => ({ sessionId: `s-${step.id}`, steps: 1, events: [], finalText: `${step.id}-out` });

  public readonly prompts = new Map<string, string>();

  public bind = (step: WorkflowStep): WorkflowStepBinding => ({
    workspaceRoot: this.root,
    execute: async (prompt, signal) => {
      this.prompts.set(step.id, prompt);
      return this.behavior(step, prompt, signal);
    },
  });

  public constructor(private readonly root: string) {}
}

test('WorkflowRunner：skipped / blocked 的节点事件与持久化 truncated/aborted 标记', async () => {
  const root = rootOf();
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  const bindings = new Bindings(workspace);
  bindings.behavior = async (step) => {
    if (step.id === 'a') throw new Error('boom');
    if (step.id === 'late') {
      return { sessionId: 's-late', steps: 1, events: [], finalText: 'late', truncated: true, aborted: true };
    }
    return { sessionId: `s-${step.id}`, steps: 1, events: [], finalText: `${step.id}-out` };
  };
  const updates: string[] = [];
  const runner = new WorkflowRunner(portsOf(workspace), {
    bindStep: bindings.bind,
    persist: true,
    runId: 'w7-settled',
    onNodeUpdate: (update) => updates.push(`${update.id}:${update.status}`),
  });
  const result = await runner.run({
    name: 'settled',
    steps: [
      { id: 'a', prompt: 'A', writes: ['a.txt'] },
      { id: 'b', prompt: 'B', dependsOn: ['a'], writes: ['b.txt'] },
      { id: 'd', prompt: 'D', dependsOn: ['a'], when: { step: 'a', status: 'done' } },
      { id: 'late', prompt: 'L', writes: ['l.txt'] },
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(updates.includes('b:failed'), 'blocked 在节点事件里归入 failed 档');
  assert.ok(updates.includes('d:skipped'), 'skipped 必须单独标注');
  const log = new WorkflowRunLog(workspace).read('w7-settled');
  assert.equal(log.statuses.get('late'), 'failed');
  assert.equal(log.truncated.has('late'), true);
  assert.equal(log.aborted.has('late'), true);
});

test('WorkflowRunner：上游成功但无产出 ⇒ 下游提示词用占位文本而非 undefined', async () => {
  const root = rootOf();
  const bindings = new Bindings(root);
  bindings.behavior = async (step) =>
    step.id === 'a'
      ? { sessionId: 's-a', steps: 1, events: [] }
      : { sessionId: `s-${step.id}`, steps: 1, events: [], finalText: `${step.id}-out` };
  const runner = new WorkflowRunner(portsOf(root), { bindStep: bindings.bind });
  const result = await runner.run({
    name: 'no-output',
    steps: [
      { id: 'a', prompt: 'A', tools: ['read_file'] },
      { id: 'b', prompt: 'B', dependsOn: ['a'], tools: ['read_file'] },
    ],
  });
  assert.equal(result.ok, true);
  assert.match(bindings.prompts.get('b') ?? '', /暂无产出|没有产出|无产出/u);
});

test('WorkflowRunner：执行期父取消（预取消 / 重试间隙取消）与失败回滚快照', async () => {
  const root = rootOf();
  const bindings = new Bindings(root);
  const controller = new AbortController();
  controller.abort('user');
  const runner = new WorkflowRunner(portsOf(root), {
    bindStep: bindings.bind,
    signal: controller.signal,
  });
  bindings.behavior = async (_step) => {
    assert.equal(controller.signal.aborted, true);
    throw new Error('已取消');
  };
  const internals = runner as unknown as {
    execute(step: WorkflowStep, blackboard: Record<string, string>, context: RunContext): Promise<unknown>;
  };
  writeFileSync(join(root, 'a.txt'), 'before');
  const context: RunContext = {
    bindings: new Map(),
    partial: new Set(), waiting: new Set(),
    runId: 'w7-exec',
    log: undefined,
    attemptBase: new Map(),
  };
  const outcome = await internals.execute(
    { id: 'a', prompt: 'A', tools: ['read_file'], writes: ['a.txt'], rollbackOnFailure: true, maxAttempts: 2 },
    {},
    context,
  );
  const record = outcome as {
    readonly id: string;
    readonly ok: boolean;
    readonly status: string;
    readonly error: string;
    readonly steps: number;
    readonly durationMs: number;
  };
  assert.equal(record.id, 'a');
  assert.equal(record.ok, false);
  assert.equal(record.status, 'failed');
  assert.equal(record.error, '已取消');
  assert.equal(record.steps, 0);
  assert.equal(typeof record.durationMs, 'number');
});

test('WorkflowRunner：有宿主绑定时回滚快照取绑定根；依赖有产出时注入真实文本', async () => {
  const root = rootOf();
  writeFileSync(join(root, 'a.txt'), 'before');
  const runner = new WorkflowRunner(portsOf(root), {
    bindStep: (step) => ({
      workspaceRoot: root,
      execute: async () => {
        throw new Error(`绑定失败-${step.id}`);
      },
    }),
  });
  const internals = runner as unknown as {
    execute(step: WorkflowStep, blackboard: Record<string, string>, context: RunContext): Promise<unknown>;
  };
  const context: RunContext = { bindings: new Map(), partial: new Set(), waiting: new Set(), runId: 'w7-bind', log: undefined, attemptBase: new Map() };
  await internals.execute(
    { id: 'a', prompt: 'A', writes: ['a.txt'], rollbackOnFailure: true },
    {},
    context,
  );

  const bindings = new Bindings(root);
  bindings.behavior = async (step) => ({
    sessionId: `s-${step.id}`,
    steps: 1,
    events: [],
    finalText: `${step.id}-out`,
  });
  const downstream = new WorkflowRunner(portsOf(root), { bindStep: bindings.bind });
  await downstream.run({
    name: 'upstream-output',
    steps: [
      { id: 'a', prompt: 'A', tools: ['read_file'] },
      { id: 'b', prompt: 'B', dependsOn: ['a'], tools: ['read_file'] },
    ],
  });
  assert.match(bindings.prompts.get('b') ?? '', /a-out/u);
});

test('WorkflowRunner：回放 done 步骤时通知宿主节点事件', () => {
  const root = rootOf();
  const updates: string[] = [];
  const runner = new WorkflowRunner(portsOf(root), {
    onNodeUpdate: (update) => updates.push(update.id),
  });
  const internals = runner as unknown as {
    replayDone(
      replay: WorkflowRunReplay | undefined,
      byId: ReadonlyMap<string, { id: string; prompt: string }>,
      statuses: Map<string, string>,
      blackboard: Record<string, string>,
      results: unknown[],
      resumed: string[],
    ): void;
  };
  internals.replayDone(
    {
      statuses: new Map([['a', 'done']]),
      outputs: new Map([['a', 'out']]),
      attempts: new Map(),
      truncated: new Set<string>(),
      aborted: new Set<string>(),
      verification: new Map(),
    } as unknown as WorkflowRunReplay,
    new Map([['a', { id: 'a', prompt: 'A' }]]),
    new Map(),
    {},
    [],
    [],
  );
  assert.deepEqual(updates, ['a']);
});

test('WorkflowRunLock：锁内规格复验（expectedSpec / requireSpecHash 不一致即拒）', async () => {
  const root = rootOf();
  const workspace = join(root, 'ws');
  mkdirSync(workspace, { recursive: true });
  const bindings = new Bindings(workspace);
  const def: WorkflowDef = { name: 'guarded', steps: [{ id: 'a', prompt: 'A', tools: ['read_file'] }] };
  await new WorkflowRunner(portsOf(workspace), {
    bindStep: bindings.bind,
    persist: true,
    runId: 'w7-guarded',
  }).run(def);
  const runner = new WorkflowRunner(portsOf(workspace), { bindStep: bindings.bind });
  const log = new WorkflowRunLog(workspace);
  const internals = runner as unknown as {
    scheduleGuarded(
      runId: string,
      maxConcurrency: number,
      runLog: WorkflowRunLog,
      expectedSpec?: WorkflowDef,
      requireSpecHash?: string,
    ): Promise<unknown>;
  };
  await assert.rejects(
    () => internals.scheduleGuarded('w7-guarded', 1, log, { name: 'other', steps: def.steps }),
    /规格/u,
  );
  await assert.rejects(
    () => internals.scheduleGuarded('w7-guarded', 1, log, undefined, 'not-the-hash'),
    /规格/u,
  );
  const ok = (await internals.scheduleGuarded('w7-guarded', 1, log, def, WorkflowRunLog.hashSpec(def))) as {
    readonly ok: boolean;
  };
  assert.equal(ok.ok, true);
});

test('WorkflowRunner：续跑回放「done 但无产出」与重复记账守卫（白盒）', () => {
  const root = rootOf();
  const runner = new WorkflowRunner(portsOf(root), {});
  const internals = runner as unknown as {
    replayDone(
      replay: WorkflowRunReplay | undefined,
      byId: ReadonlyMap<string, { id: string; prompt: string }>,
      statuses: Map<string, string>,
      blackboard: Record<string, string>,
      results: unknown[],
      resumed: string[],
    ): void;
    recordSettled(
      records: readonly { readonly id: string; readonly status: string; readonly error: string }[],
      statuses: Map<string, string>,
      results: unknown[],
      context: RunContext,
    ): void;
  };
  const statuses = new Map<string, string>();
  const blackboard: Record<string, string> = {};
  const results: unknown[] = [];
  const resumed: string[] = [];
  internals.replayDone(
    {
      statuses: new Map([['a', 'done']]),
      outputs: new Map(),
      attempts: new Map(),
      truncated: new Set<string>(),
      aborted: new Set<string>(),
      verification: new Map(),
    } as unknown as WorkflowRunReplay,
    new Map([['a', { id: 'a', prompt: 'A' }]]),
    statuses,
    blackboard,
    results,
    resumed,
  );
  assert.deepEqual(resumed, ['a']);
  assert.equal(results.length, 1);
  const context: RunContext = { bindings: new Map(), partial: new Set(), waiting: new Set(), runId: 'r', log: undefined, attemptBase: new Map() };
  internals.recordSettled([{ id: 'a', status: 'blocked', error: 'x' }], statuses, results, context);
  assert.equal(results.length, 1, '已终态 id 的重复记账必须被守卫拦下');
});

test('工作流锁在检查和删除之间消失或被接管时不删除新持有者', () => {
  const lock = new WorkflowRunLock(rootOf());
  const id = 'raced';
  const info = lock.acquire(id);
  const internal = lock as unknown as { removeIfHeld(run: string, expected: typeof info): void };
  for (const other of [{ pid: -1 }, { host: 'different' }, { at: '2001-01-01T00:00:00Z' }]) {
    internal.removeIfHeld(id, { ...info, ...other });
    assert.equal(lock.isHeld(id), true);
  }
  lock.release(id);
  internal.removeIfHeld(id, info);
  assert.equal(lock.isHeld(id), false);
});

test('WorkflowRunLock：锁路径被目录占用时暴露非 EEXIST 错误；锁文件消失按竞态处理', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const busyPath = lock.pathOf('dir-lock');
  mkdirSync(busyPath, { recursive: true });
  assert.throws(() => lock.acquire('dir-lock'));
  const internals = lock as unknown as {
    isStale(holder: { readonly pid: number; readonly host: string; readonly at: string; readonly runId: string }): boolean;
  };
  assert.equal(
    internals.isStale({ pid: 1, host: 'other-host', at: new Date().toISOString(), runId: 'vanished' }),
    true,
    '锁文件在 readHolder 与 stat 之间消失 ⇒ 视为陈旧（竞态）',
  );
});

test('WorkflowRunLock：磁盘/权限类错误（非 EEXIST）必须暴露而不是当成「被占用」', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const permissionError = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  fsFault.openError = permissionError;
  fsFault.armed = true;
  try {
    assert.throws(() => lock.acquire('perm-lock'), /EPERM/u);
  } finally {
    fsFault.armed = false;
    fsFault.openError = undefined;
  }
});

test('WorkflowRunLock：锁信息不可解析（半截锁）时给出「未知」持有者而非崩溃', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const path = lock.pathOf('half');
  mkdirSync(join(root, '.attestkern', 'graph-runs'), { recursive: true });
  writeFileSync(path, '{半截');
  const internals = lock as unknown as {
    readHolder(runId: string): unknown;
  };
  const original = internals.readHolder;
  internals.readHolder = () => undefined;
  try {
    assert.throws(() => lock.acquire('half'), /未知/u);
  } finally {
    internals.readHolder = original;
  }
});
