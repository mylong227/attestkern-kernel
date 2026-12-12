import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ShellTool } from '../../src/kernel/adapters/tool/shell/shellTool.ts';
import { ShellInteractiveTool } from '../../src/kernel/adapters/tool/shell/shellInteractiveTool.ts';
import type { ShellToolOptions } from '../../src/kernel/adapters/tool/shell/shellTool/shellToolOptions.ts';

test('host-owned shell environment is scoped to one foreground call and preserves the default path', async () => {
  const environments: (NodeJS.ProcessEnv | undefined)[] = [];
  const original = process.env['ATTESTKERN_TASK_PORT'];
  const tool = new ShellTool({ runner: { run: async (_command, options) => { environments.push(options.env); return { stdout: Buffer.from('ok'), stderr: Buffer.alloc(0), exitCode: 0, signal: null, timedOut: false, overflowed: false, aborted: false }; } } });
  const call = { id: 'env', name: 'shell', arguments: { command: 'echo task' } };
  assert.equal((await tool.handle(call, { sessionId: 'a', workspaceRoot: process.cwd(), environment: { ATTESTKERN_TASK_PORT: '42001', TMPDIR: '/task-a' } })).ok, true);
  assert.equal((await tool.handle(call, { sessionId: 'b', workspaceRoot: process.cwd() })).ok, true);
  assert.equal(environments[0]?.['ATTESTKERN_TASK_PORT'], '42001'); assert.equal(environments[0]?.['TMPDIR'], '/task-a');
  assert.equal(environments[1]?.['ATTESTKERN_TASK_PORT'], original); assert.equal(process.env['ATTESTKERN_TASK_PORT'], original);
});

test('background shell calls receive the same host environment without changing job ownership', async () => {
  let observed: NodeJS.ProcessEnv | undefined;
  const jobs = {
    start: (_command: string, environment: NodeJS.ProcessEnv) => {
      observed = environment;
      return { id: 'job-a', pid: 123, logFile: '/task-a/job.log', sessionId: 'a' };
    },
    // 2026-12-12 CR5：后台作业现在挂「命令结束释放」回调（沙箱临时工件）。
    attachRelease: () => undefined,
  } as unknown as NonNullable<ShellToolOptions['jobs']>;
  const tool = new ShellTool({ jobs });
  assert.equal((await tool.handle({ id: 'background', name: 'shell', arguments: { command: 'echo task', background: true } }, { sessionId: 'a', workspaceRoot: process.cwd(), environment: { PORT: '42002', TMP: '/task-b' } })).ok, true);
  assert.equal(observed?.['PORT'], '42002'); assert.equal(observed?.['TMP'], '/task-b');
});

test('interactive shell calls preserve the same per-attempt environment and default isolation', async () => {
  const environments: (NodeJS.ProcessEnv | undefined)[] = [];
  const tool = new ShellInteractiveTool({ probe: { hasTty: true, scriptAvailable: false }, executor: { run: async (_bin, _args, options) => { environments.push(options.env); return { exitCode: 0, signal: null, timedOut: false }; } } });
  const call = { id: 'interactive', name: 'shell_interactive', arguments: { command: 'echo task' } };
  assert.equal((await tool.handle(call, { sessionId: 'a', workspaceRoot: process.cwd(), environment: { PORT: '42003', TMPDIR: '/task-c' } })).ok, true);
  assert.equal((await tool.handle(call, { sessionId: 'b', workspaceRoot: process.cwd() })).ok, true);
  assert.equal(environments[0]?.['PORT'], '42003'); assert.equal(environments[0]?.['TMPDIR'], '/task-c'); assert.equal(environments[1]?.['PORT'], process.env['PORT']);
});
