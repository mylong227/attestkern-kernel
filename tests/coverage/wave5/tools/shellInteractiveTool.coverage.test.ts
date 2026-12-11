/**
 * 覆盖补测：`adapters/tool/shell/shellInteractiveTool.ts`（真终端直通工具）。
 *
 * 执行器与 PTY 探测全部注入（`executor` 桩 + `probe` 固定平台/TTY/`script`）：
 * 不起 shell、不依赖真实终端。覆盖校验 → 策略/裁决 → 分级 → 执行 → 如实回传全链路。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellInteractiveTool } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveTool.ts';
import { ShellCommandPolicy } from '../../../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import type { ShellInteractiveToolOptions } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveTool/shellInteractiveToolOptions.ts';
import type { InteractiveRunOptions } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveExecutor/interactiveRunOptions.ts';
import type { InteractiveRunOutcome } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveExecutor/interactiveRunOutcome.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

class StubExecutor {
  public readonly runs: {
    readonly bin: string;
    readonly args: readonly string[];
    readonly options: InteractiveRunOptions;
  }[] = [];
  public outcome: InteractiveRunOutcome = { exitCode: 0, signal: null, timedOut: false };
  public error: unknown;

  public run(
    bin: string,
    args: readonly string[],
    options: InteractiveRunOptions,
  ): Promise<InteractiveRunOutcome> {
    this.runs.push({ bin, args, options });
    if (this.error !== undefined) return Promise.reject(this.error);
    return Promise.resolve(this.outcome);
  }
}

const context: ToolContext = { sessionId: 'sess-interactive', workspaceRoot: process.cwd() };
const call = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-interactive',
  name: 'shell_interactive',
  arguments: args,
});

const toolOf = (
  executor: StubExecutor,
  overrides: Partial<ShellInteractiveToolOptions> = {},
): ShellInteractiveTool =>
  new ShellInteractiveTool({
    probe: { platform: 'linux', hasTty: true, scriptAvailable: false },
    executor,
    ...overrides,
  });

test('工具定义：command 必填，timeout_ms 可选', () => {
  const tool = toolOf(new StubExecutor());
  assert.equal(tool.definition.name, 'shell_interactive');
  assert.deepEqual(tool.definition.parameters.required, ['command']);
  assert.deepEqual(Object.keys(tool.definition.parameters.properties), ['command', 'timeout_ms']);
  assert.equal(tool.constructor, ShellInteractiveTool);
});

test('命令为空 / 只有空白 ⇒ 失败且不进入策略与执行器', async () => {
  const executor = new StubExecutor();
  let policyCalls = 0;
  const tool = toolOf(executor, {
    policy: {
      decide: () => {
        policyCalls += 1;
        return undefined;
      },
    } as unknown as ShellCommandPolicy,
  });
  for (const args of [{}, { command: '' }, { command: '   ' }]) {
    const result = await tool.handle(call(args), context);
    assert.equal(result.ok, false);
    assert.equal(result.error, '命令为空');
  }
  assert.equal(policyCalls, 0);
  assert.equal(executor.runs.length, 0);
});

test('命令超长 ⇒ 失败并给出长度与上限', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor, { maxCommandLength: 3 });
  const result = await tool.handle(call({ command: 'abcd' }), context);
  assert.equal(result.ok, false);
  assert.equal(result.error, '命令过长（4 > 3 字符）');
  assert.equal(executor.runs.length, 0);
});

test('工具层策略拒绝 ⇒ 失败且不进入裁决/执行；audit 模式放行', async () => {
  const denyExecutor = new StubExecutor();
  const denyTool = toolOf(denyExecutor, {
    policy: new ShellCommandPolicy({ mode: 'enforce', denyPrograms: ['rm'] }),
  });
  const denied = await denyTool.handle(call({ command: 'rm -rf /tmp/x' }), context);
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /命令被工具层策略拒绝/);
  assert.equal(denyExecutor.runs.length, 0);

  const auditExecutor = new StubExecutor();
  const auditTool = toolOf(auditExecutor, {
    policy: new ShellCommandPolicy({ mode: 'audit', denyPrograms: ['rm'] }),
  });
  const allowed = await auditTool.handle(call({ command: 'rm -rf /tmp/x' }), context);
  assert.equal(allowed.ok, true, allowed.error);
  assert.equal(auditExecutor.runs.length, 1);
});

test('裁决器（guard）返回说明 ⇒ 拒绝；返回 undefined ⇒ 放行', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor, {
    guard: (command) => (command === 'bad' ? '裁决器拒绝：bad' : undefined),
  });
  const denied = await tool.handle(call({ command: 'bad' }), context);
  assert.equal(denied.ok, false);
  assert.equal(denied.error, '裁决器拒绝：bad');

  const allowed = await tool.handle(call({ command: 'good' }), context);
  assert.equal(allowed.ok, true, allowed.error);
});

test('inherit 分级：以解释器 -c 直通，cwd/env/signal 透传；workspaceRoot 为空时 cwd 为 undefined', async () => {
  const executor = new StubExecutor();
  const controller = new AbortController();
  const tool = toolOf(executor);
  const result = await tool.handle(call({ command: 'vim file.txt' }), {
    ...context,
    environment: { ATTESTKERN_TEST_MARKER: 'yes' },
    signal: controller.signal,
  });
  assert.equal(result.ok, true, result.error);
  const run = executor.runs[0];
  assert.ok(run !== undefined);
  if (process.platform === 'win32') {
    assert.deepEqual(run.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.match(String(run.args[3]), /vim file\.txt/);
  } else {
    assert.equal(run.args[0], '-c');
    assert.equal(run.args[1], 'vim file.txt');
  }
  assert.equal(run.options.cwd, process.cwd());
  assert.equal(run.options.signal, controller.signal);
  assert.equal(run.options.env['ATTESTKERN_TEST_MARKER'], 'yes');
  assert.equal(run.options.timeoutMs, ShellInteractiveTool.DEFAULT_TIMEOUT_MS);
  assert.match(String(result.output), /继承的父进程终端/);
  assert.match(String(result.output), /退出码 0/);

  const emptyRoot = await tool.handle(call({ command: 'ls' }), { sessionId: 's', workspaceRoot: '' });
  assert.equal(emptyRoot.ok, true, emptyRoot.error);
  assert.equal(executor.runs[1]?.options.cwd, undefined);
});

test('pty-wrapper 分级：经 GNU script 包装，输出说明为伪终端', async () => {
  const executor = new StubExecutor();
  const tool = new ShellInteractiveTool({
    probe: { platform: 'linux', hasTty: false, scriptAvailable: true },
    executor,
  });
  const result = await tool.handle(call({ command: 'htop' }), context);
  assert.equal(result.ok, true, result.error);
  assert.equal(executor.runs[0]?.bin, 'script');
  assert.match(String(result.output), /GNU script 伪终端/);
});

test('无 TTY 且无 script ⇒ fail-closed（不交给执行器），原因可执行', async () => {
  const executor = new StubExecutor();
  const tool = new ShellInteractiveTool({
    probe: { platform: 'win32', hasTty: false, scriptAvailable: false },
    executor,
  });
  const result = await tool.handle(call({ command: 'vim' }), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /fail-closed/);
  assert.match(String(result.error), /Windows Terminal/);
  assert.equal(executor.runs.length, 0);
});

test('commandWrapper：策略裁决后包装命令文本（bubblewrap 形态示例）', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor, {
    commandWrapper: (command, cwd) => `bwrap --dev-bind / / --chdir ${cwd} sh -c '${command}'`,
  });
  await tool.handle(call({ command: 'echo hi' }), context);
  const wrapped = `bwrap --dev-bind / / --chdir ${process.cwd()} sh -c 'echo hi'`;
  assert.equal(String(executor.runs[0]?.args.join(' ')).includes(wrapped), true);
});

test('timeout_ms：缺省/非法回落默认；小于下限钳到 1000；大于上限钳到 maxTimeoutMs', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor, { timeoutMs: 2_000, maxTimeoutMs: 5_000 });
  const cases: readonly (readonly [unknown, number])[] = [
    [undefined, 2_000],
    [null, 2_000],
    ['3000', 2_000],
    [Number.NaN, 2_000],
    [Number.POSITIVE_INFINITY, 2_000],
    [500, 1_000],
    [1_500.9, 1_500],
    [9_999, 5_000],
  ];
  for (const [requested, expected] of cases) {
    await tool.handle(call({ command: 'echo hi', timeout_ms: requested }), context);
    assert.equal(executor.runs.at(-1)?.options.timeoutMs, expected, String(requested));
  }

  // maxTimeoutMs 缺省为 1 小时。
  const defaults = toolOf(new StubExecutor());
  await defaults.handle(call({ command: 'echo hi', timeout_ms: 7_200_000 }), context);
  assert.equal(defaults.capability().mode, 'inherit');
});

test('maxTimeoutMs 低于下限 ⇒ 收敛到 MIN_TIMEOUT_MS', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor, { maxTimeoutMs: 10 });
  await tool.handle(call({ command: 'echo hi', timeout_ms: 50_000 }), context);
  assert.equal(executor.runs[0]?.options.timeoutMs, ShellInteractiveTool.MIN_TIMEOUT_MS);
});

test('执行结果映射：超时 / 信号终止 / 非零退出码 / 成功', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor);

  executor.outcome = { exitCode: null, signal: 'SIGKILL', timedOut: true };
  const timeout = await tool.handle(call({ command: 'sleep 9', timeout_ms: 1_000 }), context);
  assert.equal(timeout.ok, false);
  assert.match(String(timeout.error), /交互式命令超时（1000ms/);
  assert.match(String(timeout.error), /已终止子进程/);

  executor.outcome = { exitCode: null, signal: 'SIGTERM', timedOut: false };
  const signaled = await tool.handle(call({ command: 'sleep 9' }), context);
  assert.equal(signaled.ok, false);
  assert.match(String(signaled.error), /被信号终止：SIGTERM/);

  executor.outcome = { exitCode: 3, signal: null, timedOut: false };
  const failed = await tool.handle(call({ command: 'false' }), context);
  assert.equal(failed.ok, false);
  assert.equal(failed.exitCode, 3);
  assert.match(String(failed.error), /退出码 3/);

  executor.outcome = { exitCode: 0, signal: null, timedOut: false };
  const success = await tool.handle(call({ command: 'true' }), context);
  assert.equal(success.ok, true);
  assert.match(String(success.output), /退出码 0/);

  // 既无退出码也无声明的信号（异常收尾形态）⇒ 文案回落 unknown 且 exitCode 为 undefined。
  executor.outcome = { exitCode: null, signal: null, timedOut: false };
  const unknown = await tool.handle(call({ command: 'weird' }), context);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.exitCode, undefined);
  assert.match(String(unknown.error), /退出码 unknown/);
});

test('执行器抛错 ⇒ ok:false；Error 与字符串都被归一', async () => {
  const executor = new StubExecutor();
  const tool = toolOf(executor);
  executor.error = new Error('spawn ENOENT');
  const error = await tool.handle(call({ command: 'x' }), context);
  assert.equal(error.ok, false);
  assert.equal(error.error, 'spawn ENOENT');

  executor.error = 'plain failure';
  const plain = await tool.handle(call({ command: 'x' }), context);
  assert.equal(plain.error, 'plain failure');
});

test('capability()：无 probe 时按真实进程环境探测；有 probe 时原样透传', () => {
  const injected = toolOf(new StubExecutor());
  const report = injected.capability();
  assert.equal(report.platform, 'linux');
  assert.equal(report.mode, 'inherit');

  const real = new ShellInteractiveTool({ executor: new StubExecutor() });
  const realReport = real.capability();
  assert.equal(realReport.platform, process.platform);
  assert.equal(realReport.hasTty, process.stdin.isTTY === true && process.stdout.isTTY === true);
});
