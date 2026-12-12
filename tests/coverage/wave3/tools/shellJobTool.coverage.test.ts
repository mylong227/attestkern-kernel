/**
 * 覆盖补测：`adapters/tool/shell/shellJobTool.ts`（后台作业管理工具）。
 *
 * `BackgroundJobRegistry` 换成纯对象桩（不 spawn、不读日志）：覆盖 list/status/output/kill
 * 四动作、作业不存在、空输出、字节上限钳制与描述文案（pid 缺失 / 退出码 / 已运行时长）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellJobTool } from '../../../../src/kernel/adapters/tool/shell/shellJobTool.ts';
import type { BackgroundJob } from '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts';
import type { BackgroundJobRegistry } from '../../../../src/kernel/adapters/tool/shell/backgroundJobRegistry.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';

const context: ToolContext = { sessionId: 'sess-jobs', workspaceRoot: process.cwd() };

const call = (args: Record<string, unknown>): ToolCall => ({
  id: 'call-job',
  name: 'shell_job',
  arguments: args,
});

const job = (overrides: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id: 'bg-1',
  pid: 4321,
  command: 'npm test',
  sessionId: 'sess-jobs',
  logFile: '/tmp/jobs/bg-1.log',
  startedAt: Date.now() - 3_000,
  status: 'running',
  exitCode: null,
  ...overrides,
});

const registry = (overrides: Partial<BackgroundJobRegistry>): BackgroundJobRegistry =>
  ({ isForeign: () => false, ...overrides }) as BackgroundJobRegistry;

test('list：无作业 ⇒ 明确说明；有作业 ⇒ 按顺序逐行描述', async () => {
  const empty = new ShellJobTool(registry({ list: () => [] }));
  assert.equal((await empty.handle(call({ action: 'list' }), context)).output, '当前没有后台作业（用 shell 的 background=true 启动）。');

  const jobs = [
    job({ id: 'bg-1', startedAt: Date.now() - 2_000 }),
    job({ id: 'bg-2', pid: undefined, status: 'exited', exitCode: 0, startedAt: Date.now() - 1_000 }),
  ];
  const tool = new ShellJobTool(registry({ list: () => jobs }));
  const result = await tool.handle(call({ action: 'list' }), context);
  assert.equal(result.ok, true);
  const lines = String(result.output).split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', /^bg-1 \[running\] pid=4321 已运行 2s: npm test$/u);
  assert.match(lines[1] ?? '', /^bg-2 \[exited exit=0\] pid=\? 已运行 1s: npm test$/u);
});

test('status：作业不存在 ⇒ ok:false；存在 ⇒ 描述', async () => {
  const tool = new ShellJobTool(
    registry({
      status: (id) => (id === 'bg-1' ? job({ status: 'killed' }) : undefined),
    }),
  );
  const missing = await tool.handle(call({ action: 'status', id: 'nope' }), context);
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /未找到作业 nope/);

  const found = await tool.handle(call({ action: 'status', id: 'bg-1' }), context);
  assert.equal(found.ok, true);
  assert.match(String(found.output), /bg-1 \[killed\]/);
});

test('参数：非 list 动作缺 id ⇒ 明确失败（含动作名）', async () => {
  const tool = new ShellJobTool(registry({}));
  for (const action of ['status', 'output', 'kill']) {
    const result = await tool.handle(call({ action }), context);
    assert.equal(result.ok, false, action);
    assert.match(String(result.error), new RegExp(`action=${action} 需要 id`));
  }
});

test('参数：action 缺失（undefined → 空串）⇒ 归为未知动作前先要求 id', async () => {
  const tool = new ShellJobTool(registry({}));
  const result = await tool.handle(call({}), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /action= 需要 id/);
});

test('未知 action（带 id）⇒ 列出可用动作', async () => {
  const tool = new ShellJobTool(registry({}));
  const result = await tool.handle(call({ action: 'restart', id: 'bg-1' }), context);
  assert.equal(result.ok, false);
  assert.match(String(result.error), /未知 action: restart（可用 list\/status\/output\/kill）/);
});

test('output：作业不存在 ⇒ ok:false；空日志 ⇒ （暂无输出）', async () => {
  const tool = new ShellJobTool(
    registry({
      output: (id) => (id === 'bg-1' ? '' : undefined),
      status: () => job(),
    }),
  );
  const missing = await tool.handle(call({ action: 'output', id: 'nope' }), context);
  assert.equal(missing.ok, false);
  assert.match(String(missing.error), /未找到作业 nope/);

  const empty = await tool.handle(call({ action: 'output', id: 'bg-1' }), context);
  assert.equal(empty.ok, true);
  assert.match(String(empty.output), /bg-1 \[running\][\s\S]*（暂无输出）$/u);
});

test('output：有日志 ⇒ 状态头 + 字节上限回显；max_bytes 非法值回落默认', async () => {
  const seen: number[] = [];
  const tool = new ShellJobTool(
    registry({
      output: (id, maxBytes) => {
        seen.push(maxBytes);
        return id === 'bg-1' ? 'line-1\nline-2' : undefined;
      },
      status: () => job(),
    }),
  );
  const result = await tool.handle(
    call({ action: 'output', id: 'bg-1', max_bytes: 'not-a-number' }),
    context,
  );
  assert.equal(result.ok, true);
  assert.match(String(result.output), /日志尾部（最多 32768 字节）：\nline-1\nline-2$/u);
  assert.deepEqual(seen, [32_768]);
});

test('output：max_bytes 钳制到 [1, 262144]（负数/0/小数/超大）', async () => {
  const seen: number[] = [];
  const tool = new ShellJobTool(
    registry({
      output: (_id, maxBytes) => {
        seen.push(maxBytes);
        return 'x';
      },
      status: () => undefined,
    }),
  );
  for (const requested of [-5, 0, 12.9, 999_999, Number.NaN, Number.POSITIVE_INFINITY]) {
    const result = await tool.handle(
      call({ action: 'output', id: 'bg-1', max_bytes: requested }),
      context,
    );
    assert.equal(result.ok, true, String(requested));
    // status 缺失时 head 为空串（不再重复状态行）。
    assert.doesNotMatch(String(result.output), /bg-1/);
  }
  assert.deepEqual(seen, [1, 1, 12, 262_144, 32_768, 32_768]);
});

test('kill：注册表返回 true/false 分别映射为成功与失败', async () => {
  const tool = new ShellJobTool(
    registry({ kill: (id) => id === 'bg-1' }),
  );
  const killed = await tool.handle(call({ action: 'kill', id: 'bg-1' }), context);
  assert.equal(killed.ok, true);
  assert.equal(killed.output, '已向作业 bg-1 发送终止信号。');

  const missed = await tool.handle(call({ action: 'kill', id: 'bg-2' }), context);
  assert.equal(missed.ok, false);
  assert.match(String(missed.error), /未找到作业 bg-2，或该作业没有可终止的 pid/);
});

test('定义：action 枚举与默认/上限字节数写入 schema 说明', () => {
  const tool = new ShellJobTool(registry({}));
  const props = tool.definition.parameters.properties as Record<
    string,
    { enum?: readonly string[]; description?: string }
  >;
  assert.deepEqual(props['action']?.enum, ['list', 'status', 'output', 'kill']);
  assert.match(props['max_bytes']?.description ?? '', /32768/);
  assert.match(props['max_bytes']?.description ?? '', /262144/);
  assert.deepEqual(tool.definition.parameters.required, ['action']);
});

test('定义：动作描述里给出取输出/状态的用法（模型可自助）', () => {
  const tool = new ShellJobTool(registry({}));
  assert.match(tool.definition.description, /后台/);
});

test('会话归属：其它会话的作业 ⇒ 拒绝且带 job-not-owned 机读原因', async () => {
  const seen: string[] = [];
  const tool = new ShellJobTool(
    registry({
      isForeign: (id, sessionId) => {
        seen.push(`${id}:${sessionId}`);
        return id === 'bg-9';
      },
    }),
  );
  const foreign = await tool.handle(call({ action: 'kill', id: 'bg-9' }), context);
  assert.equal(foreign.ok, false);
  assert.equal(foreign.errorCode, 'policy-denial');
  assert.match(String(foreign.error), /^job-not-owned:/u);
  assert.deepEqual(seen, ['bg-9:sess-jobs'], '必须用 ctx.sessionId 判定归属');
});

test('会话归属：list/status/output/kill 都把 ctx.sessionId 传给注册表', async () => {
  const seen: string[] = [];
  const tool = new ShellJobTool(
    registry({
      list: (sessionId) => {
        seen.push(`list:${sessionId}`);
        return [];
      },
      status: (id, sessionId) => {
        seen.push(`status:${id}:${sessionId}`);
        return job();
      },
      output: (id, _maxBytes, sessionId) => {
        seen.push(`output:${id}:${sessionId}`);
        return '';
      },
      kill: (id, sessionId) => {
        seen.push(`kill:${id}:${sessionId}`);
        return true;
      },
    }),
  );
  await tool.handle(call({ action: 'list' }), context);
  await tool.handle(call({ action: 'status', id: 'bg-1' }), context);
  await tool.handle(call({ action: 'output', id: 'bg-1' }), context);
  await tool.handle(call({ action: 'kill', id: 'bg-1' }), context);
  assert.deepEqual(seen, [
    'list:sess-jobs',
    'status:bg-1:sess-jobs',
    'output:bg-1:sess-jobs',
    // renderOutput 需要状态头，故 output 之后再取一次 status（同一会话）。
    'status:bg-1:sess-jobs',
    'kill:bg-1:sess-jobs',
  ]);
});
