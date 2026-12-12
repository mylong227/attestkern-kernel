/**
 * shell 读缓存失效锚点的语义判据（2026-12-11）。
 *
 * 口径：**命令实际派发过**即推进代次——shell 是黑盒，无法预判它是否改盘；退出码非零 /
 * 超时 / 取消同样可能已经写了文件。未派发的路径（策略拒绝 / 参数非法 / 进程启动即抛错 /
 * 后台注册表缺失）没有副作用，不得推进（否则白白作废缓存）。
 *
 * 这里用注入的 runner 桩（不 spawn），只判定代次推进时机；真实 shell 的端到端判据见
 * `tests/unit/cachedToolPortShellInvalidation.test.ts`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { ShellTool } from '../../src/kernel/adapters/tool/shell/shellTool.ts';
import type { ShellCommandPolicy } from '../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import type { ShellRunOptions } from '../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOptions.ts';
import type { ShellRunOutcome } from '../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOutcome.ts';
import type { BackgroundJob, BackgroundJobRegistry } from '../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

/** 固定工作区根（真实路径只为让 of() 归一化一致）。 */
const root = process.cwd();

const call = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-shell-anchor',
  name: 'shell',
  arguments: args,
});

const context: ToolContext = { sessionId: 'sess-shell-anchor', workspaceRoot: root };

const outcomeOf = (overrides: Partial<ShellRunOutcome> = {}): ShellRunOutcome => ({
  stdout: Buffer.from('ok'),
  stderr: Buffer.alloc(0),
  exitCode: 0,
  signal: null,
  timedOut: false,
  overflowed: false,
  aborted: false,
  ...overrides,
});

class RunnerStub {
  public outcome: ShellRunOutcome = outcomeOf();
  public error: Error | undefined;
  public calls = 0;

  public async run(_command: string, _options: ShellRunOptions): Promise<ShellRunOutcome> {
    this.calls += 1;
    if (this.error !== undefined) throw this.error;
    return this.outcome;
  }
}

class JobsStub implements Pick<BackgroundJobRegistry, 'start' | 'attachRelease'> {
  public readonly job: BackgroundJob = {
    id: 'bg-anchor',
    pid: 4242,
    command: 'npm install',
    sessionId: 'sess-anchor',
    logFile: '/tmp/bg-anchor.log',
    startedAt: 0,
    status: 'running',
    exitCode: null,
  };

  public start(): BackgroundJob {
    return this.job;
  }

  public attachRelease(): void {
    // 本用例只关心读缓存失效锚点；释放回调由注册表用例覆盖。
  }
}

/** 以进程级协调器的代次为读数（与 CachedToolPort 的失效锚点同源）。 */
const generation = (): number => WorkspaceFileCoordinator.of(root).generation;

test('命令派发过即推进：成功 / 非零退出 / 超时都推进（可能已写盘）', async () => {
  const runner = new RunnerStub();
  const tool = new ShellTool({ runner });
  const cases = [
    { outcome: outcomeOf(), ok: true },
    { outcome: outcomeOf({ exitCode: 2 }), ok: false },
    { outcome: outcomeOf({ timedOut: true }), ok: false },
  ];
  for (const { outcome, ok } of cases) {
    runner.outcome = outcome;
    const before = generation();
    const result = await tool.handle(call({ command: 'echo hi' }), context);
    assert.equal(result.ok, ok, '结果映射不得因失效锚点变化');
    assert.ok(generation() > before, '命令实际执行过就必须推进读缓存失效锚点');
  }
  assert.equal(runner.calls, cases.length);
});

test('未派发不推进：策略拒绝 / 空命令 / 启动即抛错', async () => {
  const runner = new RunnerStub();
  const deniedPolicy = { decide: () => '被策略拒绝' } as unknown as ShellCommandPolicy;
  const deniedTool = new ShellTool({ runner, policy: deniedPolicy });
  const beforeDenied = generation();
  const denied = await deniedTool.handle(call({ command: 'rm -rf /' }), context);
  assert.equal(denied.ok, false);
  assert.equal(generation(), beforeDenied, '策略拒绝没有执行，不得作废读缓存');

  const empty = await new ShellTool({ runner }).handle(call({ command: '   ' }), context);
  assert.equal(empty.ok, false);
  assert.equal(generation(), beforeDenied, '空命令没有执行，不得作废读缓存');

  const failing = new RunnerStub();
  failing.error = new Error('spawn ENOENT');
  const beforeThrow = generation();
  const failed = await new ShellTool({ runner: failing }).handle(call({ command: 'echo hi' }), context);
  assert.equal(failed.ok, false);
  assert.equal(generation(), beforeThrow, '进程启动即失败（无副作用）不得推进');
});

test('后台：启动成功推进；注册表缺失（未派发）不推进', async () => {
  const before = generation();
  const unavailable = await new ShellTool({ runner: new RunnerStub() }).handle(
    call({ command: 'npm install', background: true }),
    context,
  );
  assert.equal(unavailable.ok, false);
  assert.equal(generation(), before, '后台未启用 = 命令未派发，不得推进');

  const started = await new ShellTool({
    runner: new RunnerStub(),
    jobs: new JobsStub() as unknown as BackgroundJobRegistry,
  }).handle(call({ command: 'npm install', background: true }), context);
  assert.equal(started.ok, true);
  assert.ok(generation() > before, '后台作业已启动（可能改盘）必须推进');
});

test('工作区根为空：没有失效锚点，跳过且不新建协调器', () => {
  const before = WorkspaceFileCoordinator.cachedRootCount();
  WorkspaceFileCoordinator.invalidateReadCacheOf('');
  assert.equal(WorkspaceFileCoordinator.cachedRootCount(), before, '空根不得创建协调器');
});
