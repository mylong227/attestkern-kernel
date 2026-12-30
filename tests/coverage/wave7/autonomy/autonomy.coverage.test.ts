/**
 * wave7 补测 · 自治域（目标循环 / 工作流 DAG / 运行锁）。
 *
 * - `GoalRunner`：首轮即达成、循环中达成、取消落在三个不同时序（首轮后 / 轮首 / 末轮判定后）；
 * - `WorkflowRunner`：跳过与阻塞的节点事件、持久化写入 truncated/aborted 标记、上游无产出的
 *   占位文本、调度前和节点开始时取消、绑定目录回滚、锁内规格复验、续跑回放缺产出；
 * - `WorkflowRunLock`：磁盘错误、锁消失、接管竞态与半截锁的宽限期。
 *
 * 全部临时目录以 `attestkern-cov-y-` 为前缀；不起 git / 子进程。
 */
import assert from 'node:assert/strict';
import { WorkflowWrites } from '../../../fixtures/workflowWrites.ts';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

// 只触发指定工作区的一次文件操作，其他调用始终走真实文件系统。
const fsFault = vi.hoisted(() => ({
  beforeOpen: new Map<string, () => void>(),
  afterStat: new Map<string, () => void>(),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const trigger = (actions: Map<string, () => void>, path: string): void => {
    const action = actions.get(path);
    actions.delete(path);
    action?.();
  };
  return {
    ...actual,
    openSync: (path: string, flags: string, mode?: number): number => {
      if (flags === 'wx') trigger(fsFault.beforeOpen, path);
      return actual.openSync(path, flags, mode);
    },
    statSync: (path: string, options?: import('node:fs').StatOptions) => {
      const info = actual.statSync(path, options);
      trigger(fsFault.afterStat, path);
      return info;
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
import { GoalChecker } from '../../../../src/kernel/autonomy/goalChecker.ts';
import type { SubagentPortsShape } from '../../../../src/contracts/ports/subagent/subagentPortsShape.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepBinding } from '../../../../src/contracts/ports/autonomy/workflowStepBinding.ts';
import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';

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

/** 让真实判定器使用可控的模型答复，保留证据拼接及判定解析。 */
const checkerOf = (verdicts: readonly boolean[], onCheck?: (prompt: string) => void): GoalChecker => {
  let index = 0;
  return new GoalChecker({
    name: 'scripted-checker',
    generate: async ({ messages }) => {
      onCheck?.(String(messages.at(-1)?.content));
      const achieved = verdicts[index] ?? false;
      index += 1;
      return { text: achieved ? 'YES' : 'NO' };
    },
  });
};

const turnOf = (finalText: string, events: AgentResult['events'] = []): AgentResult => ({
  sessionId: SESSION_ID,
  finalText,
  steps: 1,
  events,
});

test('GoalRunner：首轮即达成；证据存在时把成功工具清单交给判定器', async () => {
  const prompts: string[] = [];
  const runner = new GoalRunner(
    new ScriptedAgent([turnOf('已完成', successfulTurn)]),
    checkerOf([true], prompt => prompts.push(prompt)),
    { maxIterations: 3 },
  );
  const result = await runner.run('目标');
  assert.equal(prompts.length, 1, '判定器只需检查首轮证据');
  assert.match(prompts[0]!, /read_file/u);
  assert.equal(result.achieved, true);
  assert.equal(result.iterations, 1);
  assert.match(result.reason, /达成/u);
});

test('GoalRunner：首轮执行后父取消 ⇒ 不再判定达成度', async () => {
  const controller = new AbortController();
  const runner = new GoalRunner(
    new ScriptedAgent([turnOf('第一轮')], () => controller.abort('user')),
    checkerOf([false], () => assert.fail('取消后不再调用判定器')),
    { maxIterations: 3, signal: controller.signal },
  );
  const result = await runner.run('目标');
  assert.equal(result.achieved, false);
  assert.equal(result.iterations, 1);
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
});

test('GoalRunner：首轮判定后、第二轮启动前取消 ⇒ 轮数为 1', async () => {
  const controller = new AbortController();
  const checker = checkerOf([false], () => controller.abort('user'));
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
    new ScriptedAgent([turnOf('第一轮'), turnOf('第二轮', successfulTurn)]),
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
  const checker = checkerOf([false], () => controller.abort('user'));
  const runner = new GoalRunner(new ScriptedAgent([turnOf('第一轮')]), checker, {
    maxIterations: 1,
    signal: controller.signal,
  });
  const result = await runner.run('目标');
  assert.equal(result.iterations, 1);
  assert.equal(result.reason, CANCELLED_BY_PARENT_MESSAGE);
});

const portsOf = (workspaceRoot: string): SubagentPortsShape => {
  const {
    model, storage, events, tools, sandbox, approvals, escalation, elevatedSandbox,
    spill, spiller, longTermMemory, maxSteps, goalMaxIterations,
  } = ConfigFactory.build({
    workspaceRoot, maxSteps: 2, storage: new MemoryStorage(),
    model: { name: 'workflow-test', generate: async () => ({ text: 'done' }) },
  });
  return {
    workspaceRoot, model, storage, events, tools, sandbox, approvals, escalation, elevatedSandbox,
    spill, spiller, longTermMemory, maxSteps, goalMaxIterations,
  };
};

test('工作流默认与显式工具子集都过滤递归入口并保留普通工具', async () => {
  const ports = portsOf(rootOf());
  const observed: string[][] = [];
  const runner = new WorkflowRunner({
    ...ports,
    model: {
      name: 'tool-observer',
      generate: async ({ tools }) => {
        observed.push(tools.map(tool => tool.name));
        return { text: 'done' };
      },
    },
    tools: {
      name: 'workflow-tools',
      list: () => ['read_file', 'run_plan', 'run_workflow', 'delegate'].map(name =>
        ({ name, description: name, parameters: { type: 'object', properties: {} } })),
      execute: async () => assert.fail('只观察工具清单，不应执行工具'),
    },
  });
  const result = await runner.run({
    steps: [
      { id: 'first', prompt: 'read' },
      { id: 'second', prompt: 'delegate', dependsOn: ['first'], tools: ['delegate'] },
    ],
  });
  assert.equal(result.ok, true, JSON.stringify(result.steps));
  assert.deepEqual(observed, [['read_file'], []]);
});

/** 绑定替身：记录每一次执行，行为可替换。 */
class Bindings {
  public behavior: (step: WorkflowStep, prompt: string, signal: AbortSignal) => Promise<AgentResult> =
    async (step) => ({ sessionId: `s-${step.id}`, persisted: true, steps: 1, events: [], finalText: `${step.id}-out` });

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
      return { sessionId: 's-late', persisted: true, steps: 1, events: [], finalText: 'late', truncated: true, aborted: true };
    }
    return { sessionId: `s-${step.id}`, persisted: true, steps: 1, events: [], finalText: `${step.id}-out` };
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
      ? { sessionId: 's-a', persisted: true, steps: 1, events: [] }
      : { sessionId: `s-${step.id}`, persisted: true, steps: 1, events: [], finalText: `${step.id}-out` };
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

test('WorkflowRunner：调度前或节点刚开始时取消，禁止派发和重试', async () => {
  const root = rootOf();
  const controller = new AbortController();
  const bindings = new Bindings(root);
  const attempts: unknown[] = [];
  bindings.behavior = async (_step, _prompt, signal) => {
    attempts.push(signal.reason);
    throw new Error('已取消');
  };
  const runner = new WorkflowRunner(portsOf(root), {
    bindStep: bindings.bind,
    signal: controller.signal,
    onNodeUpdate: update => {
      if (update.status === 'running') controller.abort('user');
    },
  });
  const def = { steps: [{ id: 'a', prompt: 'A', writes: ['a.txt'], rollbackOnFailure: true, maxAttempts: 2 }] };
  writeFileSync(join(root, 'a.txt'), 'before');
  const { steps: [record] } = await runner.run(def);
  assert.ok(record);
  assert.equal(record.id, 'a');
  assert.equal(record.ok, false);
  assert.equal(record.status, 'failed');
  assert.equal(record.error, 'user');
  assert.equal(record.steps, 0);
  assert.equal(typeof record.durationMs, 'number');
  assert.deepEqual(attempts, []);
  const cancelled = await runner.run(def);
  assert.equal(cancelled.steps[0]?.status, 'cancelled');
  assert.deepEqual(attempts, []);
});

test('WorkflowRunner：失败后回滚绑定工作区的改动，不改写父工作区', async () => {
  const root = rootOf();
  const child = rootOf();
  const parentFile = join(root, 'a.txt');
  const boundFile = join(child, 'a.txt');
  writeFileSync(parentFile, 'parent');
  writeFileSync(boundFile, 'child');
  const runner = new WorkflowRunner(portsOf(root), {
    bindStep: (step) => ({
      workspaceRoot: child,
      execute: async (_prompt, _signal, _key, recordWrite) => {
        writeFileSync(boundFile, 'partial');
        recordWrite?.(WorkflowWrites.effect('a.txt', 'child', 'partial'));
        throw new Error(`绑定失败-${step.id}`);
      },
    }),
  });
  const result = await runner.run({ steps: [{ id: 'a', prompt: 'A', writes: ['a.txt'], rollbackOnFailure: true }] });
  assert.equal(result.ok, false);
  assert.equal(result.steps[0]?.error, '绑定失败-a');
  assert.equal(readFileSync(boundFile, 'utf8'), 'child');
  assert.equal(readFileSync(parentFile, 'utf8'), 'parent');
});

test('WorkflowRunner：依赖有产出时注入真实文本', async () => {
  const root = rootOf();
  const bindings = new Bindings(root);
  const downstream = new WorkflowRunner(portsOf(root), { bindStep: bindings.bind });
  const result = await downstream.run({
    name: 'upstream-output',
    steps: [
      { id: 'a', prompt: 'A', tools: ['read_file'] },
      { id: 'b', prompt: 'B', dependsOn: ['a'], tools: ['read_file'] },
    ],
  });
  assert.equal(result.ok, true);
  assert.match(bindings.prompts.get('b') ?? '', /a-out/u);
});

test('WorkflowRunner：旧版 done 缺少执行证明，无法确认只读时禁止直接复用或重做', async () => {
  const root = rootOf();
  const log = new WorkflowRunLog(root);
  const id = 'legacy-unverified';
  log.create({ steps: [{ id: 'a', prompt: 'A' }] }, id, 1);
  log.appendStepEnd(id, { id: 'a', status: 'done', attempt: 1, output: 'out', steps: 1, durationMs: 1 });
  const bindings = new Bindings(root);
  const result = await new WorkflowRunner(portsOf(root), { bindStep: bindings.bind }).resume(id);
  assert.equal(result.ok, false);
  assert.deepEqual(result.resumed, []);
  assert.equal(bindings.prompts.size, 0);
  assert.match(result.steps[0]?.error ?? '', /核对/u);
});

test('WorkflowRunner：续跑时回放终态和产出，通知宿主且不再次执行', async () => {
  const root = rootOf();
  const log = new WorkflowRunLog(root);
  log.create({ steps: [{ id: 'a', prompt: 'A', tools: ['read_file'] }] }, 'replay', 1);
  log.appendStepEnd('replay', { id: 'a', status: 'done', attempt: 1, output: 'out', steps: 1, durationMs: 1 });
  const bindings = new Bindings(root);
  const updates: string[] = [];
  const result = await new WorkflowRunner(portsOf(root), {
    bindStep: bindings.bind,
    onNodeUpdate: update => updates.push(`${update.id}:${update.status}`),
  }).resume('replay');
  assert.deepEqual(updates, ['a:done']);
  assert.deepEqual(result.resumed, ['a']);
  assert.equal(result.blackboard.a, 'out');
  assert.equal(bindings.prompts.size, 0);
});

test('WorkflowRunner：续跑在锁内复验规格及预检哈希，拒绝后释放锁', async () => {
  const root = rootOf();
  const bindings = new Bindings(root);
  const def: WorkflowDef = { name: 'guarded', steps: [{ id: 'a', prompt: 'A', tools: ['read_file'] }] };
  const id = 'w7-guarded';
  const runner = new WorkflowRunner(portsOf(root), { bindStep: bindings.bind });
  const log = new WorkflowRunLog(root);
  const lock = new WorkflowRunLock(root);
  const { specHash } = log.create(def, id, 1);
  const changed = { ...def, name: 'other' };
  // 预读返回原始规格，另一运行在本次独占打开锁文件之前改写了日志。
  fsFault.beforeOpen.set(lock.pathOf(id), () => log.create(changed, id, 1));
  await assert.rejects(runner.resume(id, def), /规格/u);
  assert.equal(log.read(id).header.spec.name, 'other');
  assert.equal(lock.isHeld(id), false);
  await assert.rejects(runner.resume(id, undefined, specHash), /规格/u);
  assert.equal(lock.isHeld(id), false);
  assert.equal(bindings.prompts.size, 0);
  const ok = await runner.resume(id, changed, WorkflowRunLog.hashSpec(changed));
  assert.equal(ok.ok, true);
  assert.equal(bindings.prompts.size, 1);
});

test('WorkflowRunner：无产出的已完成步骤只回放一次，父取消不覆盖既有终态', async () => {
  const root = rootOf();
  const log = new WorkflowRunLog(root);
  const id = 'no-output';
  log.create({ steps: [{ id: 'a', prompt: 'A', tools: ['read_file'] }, { id: 'b', prompt: 'B', dependsOn: ['a'] }] }, id, 1);
  log.appendStepEnd(id, { id: 'a', status: 'done', attempt: 1, steps: 1, durationMs: 1 });
  const bindings = new Bindings(root);
  const result = await new WorkflowRunner(portsOf(root), {
    signal: AbortSignal.abort('user'),
    bindStep: bindings.bind,
  }).resume(id);
  assert.deepEqual(result.resumed, ['a']);
  assert.deepEqual(result.steps.map(step => [step.id, step.status]), [['a', 'done'], ['b', 'cancelled']]);
  assert.equal(result.steps[0]?.output, undefined);
  assert.equal(log.read(id).statuses.get('a'), 'done');
  assert.equal(bindings.prompts.size, 0);
});

test('WorkflowRunLock：检查后锁被接管，旧持有者的任一身份字段变化都阻止删除', () => {
  const lock = new WorkflowRunLock(rootOf());
  const id = 'raced';
  const path = lock.pathOf(id);
  const info = lock.acquire(id);
  for (const other of [{ pid: process.pid + 1 }, { host: 'different' }, { at: '2001-01-01T00:00:00Z' }]) {
    writeFileSync(path, JSON.stringify(info));
    utimesSync(path, 0, 0);
    const replacement = JSON.stringify({ ...info, ...other });
    fsFault.afterStat.set(path, () => writeFileSync(path, replacement));
    assert.throws(() => lock.acquire(id), /另一进程/u);
    assert.equal(readFileSync(path, 'utf8'), replacement);
  }
});

test('WorkflowRunLock：锁路径被目录占用时拒绝，检查后文件消失则重新获取', () => {
  const lock = new WorkflowRunLock(rootOf());
  mkdirSync(lock.pathOf('dir-lock'), { recursive: true });
  assert.throws(() => lock.acquire('dir-lock'));
  const id = 'vanished';
  const path = lock.pathOf(id);
  lock.acquire(id);
  fsFault.afterStat.set(path, () => {
    rmSync(path);
    throw Object.assign(new Error('锁已移走'), { code: 'ENOENT' });
  });
  const acquired = lock.acquire(id);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), acquired);
  assert.equal(lock.isHeld(id), true);
  lock.release(id);
  assert.equal(lock.isHeld(id), false);
});

test('WorkflowRunLock：磁盘权限错误按原样抛出，不能当成被占用', () => {
  const lock = new WorkflowRunLock(rootOf());
  const permissionError = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  fsFault.beforeOpen.set(lock.pathOf('perm-lock'), () => { throw permissionError; });
  assert.throws(() => lock.acquire('perm-lock'), error => error === permissionError);
});

test('WorkflowRunLock：半截锁在宽限期内保留，争锁后文件消失时提示未知持有者', () => {
  const lock = new WorkflowRunLock(rootOf());
  const id = 'half';
  const path = lock.pathOf(id);
  lock.acquire(id);
  writeFileSync(path, '{半截');
  assert.throws(() => lock.acquire(id), /host=unknown/u);
  assert.equal(readFileSync(path, 'utf8'), '{半截');
  fsFault.beforeOpen.set(path, () => {
    rmSync(path);
    throw Object.assign(new Error('争锁失败'), { code: 'EEXIST' });
  });
  assert.throws(() => lock.acquire(id), /未知/u);
});
