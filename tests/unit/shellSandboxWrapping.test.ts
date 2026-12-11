/**
 * OS 沙箱命令包装接线判据（2026-11-08 收口）。
 *
 * 背景：`shell` 早就经 `commandWrapper` 把命令包进选中后端，但 `shell_interactive`
 * 只做策略裁决就直通终端——**同一个 profile，两条执行路径两种隔离语义**。这是本仓
 * 「声明未接线」缺陷形态的又一例：能力表写着 bwrap/seatbelt 可用，交互式却裸跑。
 *
 * 本套用例锁三条：
 *  1. `shell`：包装在策略裁决之后应用到**实际执行文本**（非原始命令）；
 *  2. `shell_interactive`：同样应用包装（此前缺失），且 PTY 分级仍照常；
 *  3. 未注入包装时两条路径都保持原文（嵌入方/测试零行为变更）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellInteractiveTool } from '../../src/kernel/adapters/tool/shell/shellInteractiveTool.ts';
import { ShellTool } from '../../src/kernel/adapters/tool/shell/shellTool.ts';
import { ShellCommandPolicy } from '../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import type { ShellRunOutcome } from '../../src/kernel/adapters/tool/shell/shellProcessRunner.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

/** 成功执行的最小 outcome。 */
const okOutcome = (): ShellRunOutcome => ({
  stdout: Buffer.from('ok'),
  stderr: Buffer.alloc(0),
  exitCode: 0,
  signal: null,
  timedOut: false,
  overflowed: false,
  aborted: false,
});

/** 固定上下文（工作区 = 当前目录，避免真实 chdir）。 */
const context: ToolContext = { sessionId: 'sess-test', workspaceRoot: process.cwd() };

/** 造一次 shell 调用。 */
const shellCall = (command: string, extra: Record<string, unknown> = {}): ToolCall => ({
  id: 'call-shell',
  name: 'shell',
  arguments: { command, ...extra },
});

/** 造一次 shell_interactive 调用。 */
const interactiveCall = (command: string): ToolCall => ({
  id: 'call-interactive',
  name: 'shell_interactive',
  arguments: { command },
});

test('shell：命令包装应用到实际执行文本（策略裁决用的是原始命令）', async () => {
  const seen: string[] = [];
  const tool = new ShellTool({
    runner: {
      run: async (command) => {
        seen.push(command);
        return okOutcome();
      },
    },
    commandWrapper: (command, cwd) => `bwrap --bind ${cwd} / -- ${command}`,
  });
  const result = await tool.handle(shellCall('echo hi'), context);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(seen, [`bwrap --bind ${process.cwd()} / -- echo hi`]);
});

test('shell：策略拒绝时不执行、也不调用包装', async () => {
  const seen: string[] = [];
  let wrapped = 0;
  const tool = new ShellTool({
    policy: new ShellCommandPolicy({
      mode: 'enforce',
      denyPrograms: ['rm'],
    }),
    runner: {
      run: async (command) => {
        seen.push(command);
        return okOutcome();
      },
    },
    commandWrapper: (command) => {
      wrapped += 1;
      return command;
    },
  });
  const result = await tool.handle(shellCall('rm -rf /'), context);
  assert.equal(result.ok, false);
  assert.deepEqual(seen, []);
  assert.equal(wrapped, 0, '被策略拒绝的命令不得再进包装（否则等于给了它执行路径）');
});

test('shell_interactive：命令包装同样应用（此前该支路裸跑）', async () => {
  const seen: { bin: string; args: readonly string[] }[] = [];
  const tool = new ShellInteractiveTool({
    probe: { hasTty: true, scriptAvailable: false },
    executor: {
      run: async (bin, args) => {
        seen.push({ bin, args });
        return { exitCode: 0, signal: null, timedOut: false };
      },
    },
    commandWrapper: (command) => `WRAPPED(${command})`,
  });
  const result = await tool.handle(interactiveCall('vim'), context);
  assert.equal(result.ok, true, result.error);
  assert.equal(seen.length, 1);
  assert.ok(
    seen[0]!.args.some((arg) => arg.includes('WRAPPED(vim)')) || seen[0]!.bin.includes('WRAPPED(vim)'),
    `包装文本必须进入实际 argv，实际：${JSON.stringify(seen[0])}`,
  );
});

test('shell_interactive：未注入包装时保持原文（零行为变更）', async () => {
  const seen: { bin: string; args: readonly string[] }[] = [];
  const tool = new ShellInteractiveTool({
    probe: { hasTty: true, scriptAvailable: false },
    executor: {
      run: async (bin, args) => {
        seen.push({ bin, args });
        return { exitCode: 0, signal: null, timedOut: false };
      },
    },
  });
  const result = await tool.handle(interactiveCall('vim'), context);
  assert.equal(result.ok, true, result.error);
  assert.ok(
    seen[0]!.args.some((arg) => arg.includes('vim')),
    `未注入包装时应逐字执行原文，实际：${JSON.stringify(seen[0])}`,
  );
});
