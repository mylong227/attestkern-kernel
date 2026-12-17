/**
 * 工作流就绪调度判据（`WorkflowReadyScheduler`，L0 → L1，2026-11-08）。
 *
 * 调度器把静态 DAG 的「层屏障」换成**就绪队列**：每轮裁决可执行步骤、按底位级填满并发槽、
 * 等任意一个完成再重算。本套用例钉住：
 *  1. 依赖顺序（下游必须在上游终态之后执行）与并发上限；
 *  2. 取消：未执行步骤统一记 `cancelled`（父取消原因），不再启动新步骤；
 *  3. 无进展保护：依赖永远不满足 ⇒ `blocked`（不静默丢步骤、不空转）；
 *  4. 静态裁决：`when` 不成立记 `skipped`、失败依赖记 `blocked`、依赖满足记 runnable。
 */
import assert from 'node:assert/strict';
import { WorkflowLayerPolicy } from '../../src/kernel/autonomy/workflowLayerPolicy.ts';
import { test } from 'vitest';

import { WorkflowReadyScheduler, type ReadyVerdict } from '../../src/kernel/autonomy/workflowReadyScheduler.ts';
import { WorkflowStepStatuses } from '../../src/kernel/autonomy/workflowStepStatuses.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../../src/kernel/subagent/subagentTypes.ts';
import type { WorkflowStep } from '../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepResult } from '../../src/kernel/autonomy/workflowTypes/workflowStepResult.ts';
import type { WorkflowStepStatus } from '../../src/contracts/ports/autonomy/workflowStepStatus.ts';

/** 造一个步骤。 */
const step = (id: string, dependsOn?: readonly string[], when?: WorkflowStep['when']): WorkflowStep => ({
  id,
  prompt: id,
  ...(dependsOn !== undefined ? { dependsOn } : {}),
  ...(when !== undefined ? { when } : {}),
});

/** 造一个步骤结果。 */
const result = (id: string, status: WorkflowStepStatus): WorkflowStepResult => ({
  id,
  ok: status === 'done',
  status,
  steps: 1,
  durationMs: 1,
});

/** 可编程的调度钩子。 */
class FakeHooks {
  public readonly executed: string[] = [];
  public readonly settled: ReadyVerdict['settled'][number][] = [];
  public readonly statuses = new Map<string, WorkflowStepStatus>();
  public running = 0;
  public maxRunning = 0;
  private cancelled = false;
  public cancelAfterFirst = false;

  public constructor(
    private readonly byId: ReadonlyMap<string, WorkflowStep>,
    public readonly maxConcurrency = 2,
    public readonly priority: ReadonlyMap<string, number> | undefined = undefined,
  ) {}

  public isCancelled(): boolean {
    return this.cancelled;
  }

  public async execute(id: string): Promise<WorkflowStepResult> {
    this.running += 1;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    await Promise.resolve();
    this.running -= 1;
    if (this.cancelAfterFirst) this.cancelled = true;
    return result(id, 'done');
  }

  public onSettled(records: ReadyVerdict['settled']): void {
    for (const record of records) {
      this.settled.push(record);
      this.statuses.set(record.id, record.status);
    }
  }

  public onExecuted(done: WorkflowStepResult): void {
    this.executed.push(done.id);
    this.statuses.set(done.id, done.status);
  }

  public classify(pending: ReadonlySet<string>): ReadyVerdict {
    return WorkflowReadyScheduler.classify(
      pending,
      this.byId,
      this.statuses,
      {},
      (deps) => WorkflowReadyScheduler.blockedReason(deps),
    );
  }

  /** 按钩子接口交给调度器。 */
  public hooks(): ConstructorParameters<typeof WorkflowReadyScheduler>[0] {
    return {
      maxConcurrency: this.maxConcurrency,
      priority: this.priority,
      isCancelled: () => this.isCancelled(),
      execute: (id) => this.execute(id),
      onSettled: (records) => this.onSettled(records),
      onExecuted: (done) => this.onExecuted(done),
      classify: (pending) => this.classify(pending),
    };
  }
}

/** 造一个 byId 索引。 */
const index = (steps: readonly WorkflowStep[]): ReadonlyMap<string, WorkflowStep> =>
  new Map(steps.map((entry) => [entry.id, entry]));

test('依赖顺序 + 并发上限：下游只在上游终态后执行', async () => {
  const steps = [step('a'), step('b', ['a']), step('c')];
  const hooks = new FakeHooks(index(steps), 2);
  await new WorkflowReadyScheduler(hooks.hooks()).run(steps.map((entry) => entry.id));
  assert.deepEqual([...hooks.executed].sort(), ['a', 'b', 'c']);
  assert.ok(hooks.executed.indexOf('a') < hooks.executed.indexOf('b'), 'b 必须在 a 之后');
  assert.ok(hooks.maxRunning <= 2, `并发不得超过 2（实际 ${String(hooks.maxRunning)}）`);
});

test('取消：未执行步骤统一记 cancelled（父取消原因），不再启动新步骤', async () => {
  const steps = [step('a'), step('b'), step('c')];
  const hooks = new FakeHooks(index(steps), 1);
  hooks.cancelAfterFirst = true;
  await new WorkflowReadyScheduler(hooks.hooks()).run(['a', 'b', 'c']);
  const cancelled = hooks.settled.filter((record) => record.status === 'cancelled');
  assert.equal(cancelled.length, 2, '剩余两步都应记 cancelled');
  for (const record of cancelled) assert.equal(record.error, CANCELLED_BY_PARENT_MESSAGE);
});

test('无进展保护：依赖永不满足 ⇒ blocked（不静默丢步骤）', async () => {
  // b 依赖一个不在集合里的步骤：永远无法就绪。
  const steps = [step('a'), step('b', ['missing'])];
  const hooks = new FakeHooks(index(steps), 2);
  await new WorkflowReadyScheduler(hooks.hooks()).run(['a', 'b']);
  assert.deepEqual(hooks.executed, ['a']);
  assert.equal(hooks.settled[0]?.id, 'b');
  assert.equal(hooks.settled[0]?.status, 'blocked');
  assert.match(hooks.settled[0]?.error ?? '', /无进展/u);
});

test('索引缺失或条件步骤尚未完成时不提前派发或跳过', () => {
  const byId = index([step('conditional', [], { step: 'waiting', status: 'done' })]);
  const verdict = WorkflowReadyScheduler.classify(
    new Set(['missing', 'conditional']), byId, new Map(), {}, (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(verdict.runnable, []);
  assert.deepEqual(verdict.settled, []);
});

test('写入目录指向工作区根或父级时，不能假设两个步骤相互独立', () => {
  const writer = (id: string, target: string): WorkflowStep => ({
    ...step(id), tools: ['write_file'], writes: [target],
  });
  const one = writer('one', 'src/a');
  assert.equal(WorkflowLayerPolicy.shouldSerialize([one, writer('two', 'src/b')]), false);
  for (const path of ['..', '../outside', '.', 'src/..']) {
    const other = writer('two', path);
    assert.equal(WorkflowLayerPolicy.shouldSerialize([one, other]), true);
    assert.equal(WorkflowLayerPolicy.shouldSerialize([other, one]), true);
  }
});

test('静态裁决：when 不成立 ⇒ skipped；失败依赖 ⇒ blocked；依赖满足 ⇒ runnable', () => {
  const steps = [
    step('test'),
    step('fix', ['test'], { step: 'test', status: 'failed' }),
    step('after', ['test']),
  ];
  const byId = index(steps);

  const skipVerdict = WorkflowReadyScheduler.classify(
    new Set(['fix']),
    byId,
    new Map([['test', 'done']]),
    {},
    (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(skipVerdict.runnable, []);
  assert.equal(skipVerdict.settled[0]?.status, 'skipped');
  assert.match(skipVerdict.settled[0]?.error ?? '', /条件未成立/u);

  const blockedVerdict = WorkflowReadyScheduler.classify(
    new Set(['after']),
    byId,
    new Map([['test', 'failed']]),
    {},
    (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(blockedVerdict.runnable, []);
  assert.equal(blockedVerdict.settled[0]?.status, 'blocked');
  assert.match(blockedVerdict.settled[0]?.error ?? '', /上游依赖失败/u);

  const runnable = WorkflowReadyScheduler.classify(
    new Set(['fix']),
    byId,
    new Map([['test', 'failed']]),
    {},
    (deps) => WorkflowReadyScheduler.blockedReason(deps),
  );
  assert.deepEqual(runnable.runnable, ['fix']);

  assert.equal(WorkflowStepStatuses.blocksDownstream('failed'), true);
  assert.equal(WorkflowStepStatuses.blocksDownstream('skipped'), false);
});
