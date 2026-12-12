/**
 * 覆盖补测：`adapters/tool/shell/shellTool.ts`（前台命令工具）。
 *
 * 执行器/闸门/账本/后台注册表全部注入桩：不 spawn 真实 shell。覆盖
 * 校验（空命令 / 过长）、策略与 guard 拒绝、workspaceRoot 缺省、命令包装、后台起停、
 * 账本失效（含失败吞掉）、并发闸门、超时钳制、结果映射全分支（取消 > 超时 > 截断 > 信号 > 退出码）
 * 与失败位置候选（堆栈帧）提取。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellTool } from '../../../../src/kernel/adapters/tool/shell/shellTool.ts';
import { ShellCommandPolicy } from '../../../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import type { BackgroundJob } from '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts';
import type { BackgroundJobRegistry } from '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts';
import type { FileContentLedger } from '../../../../src/kernel/adapters/tool/fs/fileContentLedger.ts';
import type { ShellRunOptions } from '../../../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOptions.ts';
import type { ShellRunOutcome } from '../../../../src/kernel/adapters/tool/shell/shellProcessRunner/shellRunOutcome.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const okOutcome = (overrides: Partial<ShellRunOutcome> = {}): ShellRunOutcome => ({
  stdout: Buffer.from('ok'),
  stderr: Buffer.alloc(0),
  exitCode: 0,
  signal: null,
  timedOut: false,
  overflowed: false,
  aborted: false,
  ...overrides,
});

class StubRunner {
  public readonly runs: { readonly command: string; readonly options: ShellRunOptions }[] = [];
  public outcome: ShellRunOutcome = okOutcome();
  public error: Error | undefined;

  public async run(command: string, options: ShellRunOptions): Promise<ShellRunOutcome> {
    this.runs.push({ command, options });
    if (this.error !== undefined) throw this.error;
    return this.outcome;
  }
}

class StubLedger {
  public readonly calls: { readonly command: string; readonly root: string }[] = [];
  public fail = false;

  public forgetMentionedIn(command: string, workspaceRoot: string): void {
    this.calls.push({ command, root: workspaceRoot });
    if (this.fail) throw new Error('ledger unavailable');
  }
}

class StubJobs {
  public readonly starts: {
    readonly command: string;
    readonly env: NodeJS.ProcessEnv;
    readonly sessionId: string | undefined;
  }[] = [];
  public readonly releases: string[] = [];
  public job: BackgroundJob = {
    id: 'bg-7',
    pid: 987,
    command: 'npm test',
    sessionId: 'sess-shell',
    logFile: '/tmp/jobs/bg-7.log',
    startedAt: 0,
    status: 'running',
    exitCode: null,
  };
  public fail = false;

  public start(
    command: string,
    env: NodeJS.ProcessEnv,
    options: { readonly cwd?: string | undefined; readonly sessionId?: string | undefined } = {},
  ): BackgroundJob {
    this.starts.push({ command, env, sessionId: options.sessionId });
    if (this.fail) throw new Error('spawn failed');
    return this.job;
  }

  public attachRelease(id: string, release: () => void): void {
    this.releases.push(`${id}:${String(release !== undefined)}`);
  }
}

class StubGovernor {
  public readonly calls: {
    readonly sessionId: string;
    readonly options: { readonly signal?: AbortSignal | undefined };
  }[] = [];
  public fail = false;

  public async run<T>(
    sessionId: string,
    task: () => Promise<T>,
    options: { readonly signal?: AbortSignal | undefined },
  ): Promise<T> {
    this.calls.push({ sessionId, options });
    if (this.fail) throw new Error('队列已满');
    return task();
  }
}

const root = process.cwd();
const context: ToolContext = { sessionId: 'sess-shell', workspaceRoot: root };

const call = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-shell',
  name: 'shell',
  arguments: args,
});

test('参数：空命令 / 超过长度上限 ⇒ 失败（不执行）', async () => {
  const runner = new StubRunner();
  const tool = new ShellTool({ runner });
  const missing = await tool.handle(call({}), context);
  assert.equal(missing.ok, false);
  assert.equal(missing.error, '命令为空');

  const empty = await tool.handle(call({ command: '   ' }), context);
  assert.equal(empty.ok, false);
  assert.equal(empty.error, '命令为空');

  const long = new ShellTool({ runner, maxCommandLength: 5 });
  const tooLong = await long.handle(call({ command: '123456' }), context);
  assert.equal(tooLong.ok, false);
  assert.match(String(tooLong.error), /命令过长（6 > 5 字符）/);
  assert.equal(runner.runs.length, 0);
});

test('策略 / guard 拒绝 ⇒ 不执行（工具层纵深）', async () => {
  const runner = new StubRunner();
  const policy = new ShellCommandPolicy({ mode: 'enforce', denyPrograms: ['rm'] });
  const denied = await new ShellTool({ runner, policy }).handle(
    call({ command: 'rm -rf build' }),
    context,
  );
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /命令被工具层策略拒绝/);

  const guarded = await new ShellTool({
    runner,
    guard: (command) => (command.includes('secret') ? '命中注入裁决' : undefined),
  }).handle(call({ command: 'echo secret' }), context);
  assert.equal(guarded.ok, false);
  assert.equal(guarded.error, '命中注入裁决');
  assert.equal(runner.runs.length, 0);
});

test('执行参数：cwd / 清理后环境 + 注入环境 / 超时钳制 / PTY / 取消信号', async () => {
  const runner = new StubRunner();
  const controller = new AbortController();
  const tool = new ShellTool({ runner, timeoutMs: 30_000, maxTimeoutMs: 2_000 });
  await tool.handle(call({ command: 'echo hi', tty: true, timeout_ms: -5 }), {
    ...context,
    environment: { PATH: '/custom', EXTRA: '1' },
    signal: controller.signal,
  });
  const run = runner.runs[0];
  assert.equal(run?.command, 'echo hi');
  assert.equal(run?.options.cwd, root);
  assert.equal(run?.options.env['EXTRA'], '1');
  assert.equal(run?.options.env['PATH'], '/custom');
  assert.equal(run?.options.timeoutMs, 1_000, '负数钳到最小超时');
  assert.equal(run?.options.pty, true);
  assert.equal(run?.options.signal, controller.signal);

  // 非数字 ⇒ 回落默认；超大 ⇒ 钳到 maxTimeoutMs。
  await tool.handle(call({ command: 'echo hi', timeout_ms: 'soon' }), context);
  assert.equal(runner.runs[1]?.options.timeoutMs, 30_000);
  await tool.handle(call({ command: 'echo hi', timeout_ms: 999_999 }), context);
  assert.equal(runner.runs[2]?.options.timeoutMs, 2_000);
});

test('workspaceRoot 为空 ⇒ cwd undefined（已知宽松路径，仍执行）', async () => {
  const runner = new StubRunner();
  const tool = new ShellTool({ runner });
  const result = await tool.handle(call({ command: 'echo hi' }), {
    sessionId: 's',
    workspaceRoot: '',
  });
  assert.equal(result.ok, true);
  assert.equal(runner.runs[0]?.options.cwd, undefined);
});

test('commandWrapper：包装器拿到的 cwd 在 workspaceRoot 缺省时回落进程 cwd', async () => {
  const runner = new StubRunner();
  const seen: string[] = [];
  const tool = new ShellTool({
    runner,
    commandWrapper: (command, cwd) => {
      seen.push(cwd);
      return command;
    },
  });
  await tool.handle(call({ command: 'echo hi' }), { sessionId: 's', workspaceRoot: '' });
  assert.deepEqual(seen, [process.cwd()]);
});

test('commandWrapper：包装文本进入实际执行；未注入则原文', async () => {
  const runner = new StubRunner();
  const wrapped = new ShellTool({ runner, commandWrapper: (command) => `bwrap(${command})` });
  await wrapped.handle(call({ command: 'echo hi' }), context);
  assert.equal(runner.runs[0]?.command, 'bwrap(echo hi)');
  assert.equal(runner.runs[0]?.options.cwd, root);
});

test('账本失效：成功与后台路径都调用；workspaceRoot 空或账本抛错时不影响结果', async () => {
  const runner = new StubRunner();
  const ledger = new StubLedger();
  const tool = new ShellTool({ runner, ledger: ledger as unknown as FileContentLedger });
  await tool.handle(call({ command: 'touch a.txt' }), context);
  assert.deepEqual(ledger.calls, [{ command: 'touch a.txt', root }]);

  ledger.fail = true;
  const survived = await tool.handle(call({ command: 'touch b.txt' }), context);
  assert.equal(survived.ok, true, '账本失效失败不影响命令结果');

  ledger.calls.length = 0;
  await tool.handle(call({ command: 'touch c.txt' }), { sessionId: 's', workspaceRoot: '' });
  assert.equal(ledger.calls.length, 0);
});

test('后台：未注入注册表 ⇒ 明确失败；注入 ⇒ 作业信息 + 环境透传', async () => {
  const runner = new StubRunner();
  const noJobs = await new ShellTool({ runner }).handle(
    call({ command: 'npm install', background: true }),
    context,
  );
  assert.equal(noJobs.ok, false);
  assert.match(String(noJobs.error), /后台执行未启用/);

  const jobs = new StubJobs();
  const tool = new ShellTool({ runner, jobs: jobs as unknown as BackgroundJobRegistry });
  const result = await tool.handle(call({ command: 'npm install', background: true }), {
    ...context,
    environment: { EXTRA: '1' },
  });
  assert.equal(result.ok, true);
  assert.match(String(result.output), /已在后台启动：bg-7（pid 987）/);
  assert.match(String(result.output), /shell_job \{action:"output", id:"bg-7"\}/);
  assert.match(String(result.output), /日志：\/tmp\/jobs\/bg-7\.log/);
  assert.equal(jobs.starts[0]?.env['EXTRA'], '1');
  assert.equal(jobs.starts[0]?.sessionId, 'sess-shell', '会话 id 必须随作业归属落库（R4/p19-1）');
  assert.equal(jobs.releases.length, 1, '作业结束释放回调必须登记到注册表（R4/p22-5）');
  assert.equal(runner.runs.length, 0, '后台路径不经过前台执行器');

  jobs.fail = true;
  const failed = await tool.handle(call({ command: 'npm install', background: true }), context);
  assert.equal(failed.ok, false);
  assert.match(String(failed.error), /spawn failed/);

  jobs.fail = false;
  jobs.job = { ...jobs.job, pid: undefined };
  const noPid = await tool.handle(call({ command: 'npm install', background: true }), context);
  assert.match(String(noPid.output), /pid \?/);
});

test('结果映射：取消 > 超时 > 截断 > 信号 > 非零退出 > 成功', async () => {
  const runner = new StubRunner();
  const tool = new ShellTool({ runner });

  runner.outcome = okOutcome({ aborted: true, timedOut: true, overflowed: true });
  const aborted = await tool.handle(call({ command: 'sleep 9' }), context);
  assert.equal(aborted.ok, false);
  assert.match(String(aborted.error), /命令被会话取消/);

  runner.outcome = okOutcome({ timedOut: true, overflowed: true });
  const timeout = await tool.handle(call({ command: 'sleep 9', timeout_ms: 2_500 }), context);
  assert.match(String(timeout.error), /命令超时（2500ms）/);

  runner.outcome = okOutcome({ overflowed: true, stdout: Buffer.from('lots') });
  const overflow = await tool.handle(call({ command: 'yes' }), context);
  assert.match(String(overflow.error), /输出超出上限/);
  assert.equal(overflow.output, 'lots');

  runner.outcome = okOutcome({ signal: 'SIGTERM', exitCode: null, stdout: Buffer.alloc(0), stderr: Buffer.from('bye') });
  const signaled = await tool.handle(call({ command: 'long' }), context);
  assert.match(String(signaled.error), /命令被信号终止：SIGTERM/);
  assert.equal(signaled.output, '[stderr] bye');

  runner.outcome = okOutcome({ exitCode: 2, stdout: Buffer.from('out'), stderr: Buffer.from('err') });
  const failed = await tool.handle(call({ command: 'false' }), context);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, '命令退出码 2');
  assert.equal(failed.output, 'out\n[stderr] err');
  assert.equal(failed.exitCode, 2);

  runner.outcome = okOutcome({ exitCode: null, signal: null });
  const unknown = await tool.handle(call({ command: 'mystery' }), context);
  assert.match(String(unknown.error), /命令退出码 unknown/);
  assert.equal(unknown.exitCode, undefined);

  runner.outcome = okOutcome({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
  const quiet = await tool.handle(call({ command: 'true' }), context);
  assert.equal(quiet.ok, true);
  assert.equal(quiet.output, '');

  // 超时且没有任何输出 ⇒ 失败结果不带 output 字段，且 frameHint('') 走早返回。
  runner.outcome = okOutcome({
    timedOut: true,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  });
  const silentTimeout = await tool.handle(call({ command: 'sleep 9' }), context);
  assert.equal(silentTimeout.ok, false);
  assert.equal(silentTimeout.output, undefined);
  assert.match(String(silentTimeout.error), /命令超时/);

  // 非零退出且没有输出 ⇒ 只带 error 与真实 exitCode。
  runner.outcome = okOutcome({ exitCode: 3, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
  const silentFailure = await tool.handle(call({ command: 'false' }), context);
  assert.equal(silentFailure.ok, false);
  assert.equal(silentFailure.output, undefined);
  assert.equal(silentFailure.exitCode, 3);
});

test('consoleFallback：如实上报两次启动（并带输出）', async () => {
  const runner = new StubRunner();
  const tool = new ShellTool({ runner });
  runner.outcome = okOutcome({ consoleFallback: true, exitCode: 1, stdout: Buffer.from('hi') });
  const result = await tool.handle(call({ command: 'echo hi' }), context);
  assert.match(String(result.output), /首次启动在 DLL 初始化阶段失败/);
  assert.match(String(result.error), /命令退出码 1/);
});

test('失败位置候选：从输出抽堆栈帧；纯噪声不生成假信号', async () => {
  const runner = new StubRunner();
  const tool = new ShellTool({ runner });

  runner.outcome = okOutcome({
    exitCode: 1,
    stdout: Buffer.from('Error: boom\n    at run (src/a.ts:12:34)'),
  });
  const hinted = await tool.handle(call({ command: 'npm test' }), context);
  assert.match(String(hinted.error), /位置候选（文件:行）：src\/a\.ts:12/);
  assert.equal(hinted.output, 'Error: boom\n    at run (src/a.ts:12:34)');

  runner.outcome = okOutcome({
    exitCode: 1,
    stdout: Buffer.from('    at node:internal/x (node:internal/y:1:2)\n'),
  });
  const noise = await tool.handle(call({ command: 'npm test' }), context);
  assert.equal(noise.error, '命令退出码 1');
});

test('执行器抛错 ⇒ 归为失败结果（不向调用方抛）', async () => {
  const runner = new StubRunner();
  runner.error = new Error('spawn ENOENT');
  const result = await new ShellTool({ runner }).handle(call({ command: 'echo hi' }), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, 'spawn ENOENT');
});

test('并发闸门：注入后经它执行（透传 session/信号）；闸门拒绝 ⇒ 失败结果', async () => {
  const runner = new StubRunner();
  const governor = new StubGovernor();
  const controller = new AbortController();
  const tool = new ShellTool({ runner, governor: governor as never });
  const ok = await tool.handle(call({ command: 'echo hi' }), {
    ...context,
    signal: controller.signal,
  });
  assert.equal(ok.ok, true);
  assert.equal(governor.calls[0]?.sessionId, 'sess-shell');
  assert.equal(governor.calls[0]?.options.signal, controller.signal);
  assert.equal(runner.runs.length, 1);

  governor.fail = true;
  const rejected = await tool.handle(call({ command: 'echo hi' }), context);
  assert.equal(rejected.ok, false);
  assert.match(String(rejected.error), /队列已满/);
});

test('工具定义与常量：最小/最大超时对外暴露且与 schema 文案一致', () => {
  assert.equal(ShellTool.MIN_TIMEOUT_MS, 1_000);
  assert.equal(ShellTool.DEFAULT_MAX_TIMEOUT_MS, 600_000);
  const tool = new ShellTool();
  assert.deepEqual(tool.definition.parameters.required, ['command']);
  const properties = tool.definition.parameters.properties as Record<
    string,
    { description?: string }
  >;
  assert.match(properties['timeout_ms']?.description ?? '', /1000/);
  assert.match(properties['timeout_ms']?.description ?? '', /600000/);
});

test('MAX_FRAME_HINTS：最多 5 条位置候选（防刷屏）', async () => {
  const runner = new StubRunner();
  const frames = Array.from({ length: 9 }, (_, index) => `    at f${String(index)} (src/f${String(index)}.ts:${String(index + 1)}:1)`).join('\n');
  runner.outcome = okOutcome({ exitCode: 1, stdout: Buffer.from(frames) });
  const result = await new ShellTool({ runner }).handle(call({ command: 'test' }), context);
  const listed = String(result.error).split('：')[1] ?? '';
  assert.equal(listed.split('、').length, 5);
});

