/**
 * 覆盖补测：`adapters/tool/code/codeExecutorTool.ts`（run_code 工具）。
 *
 * `CodeInterpreter` 用模块桩：不创建 Worker、不执行模型代码；只验证「程序结果映射」与
 * 「程序内调用必须过拒绝名单 + 门禁 + 工具端口」这条治理链。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { CodeInterpreterDeps } from '../../../../src/kernel/adapters/tool/code/codeInterpreter/codeInterpreterDeps.ts';
import type { CodeRunResult } from '../../../../src/kernel/adapters/tool/code/codeInterpreter/codeRunResult.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

interface RunInvocation {
  readonly code: string;
  readonly deps: CodeInterpreterDeps;
}

const state = vi.hoisted(() => ({
  runs: [] as RunInvocation[],
  result: { ok: true, output: 'done', calls: 0 } as CodeRunResult,
  inner: undefined as ToolCall | undefined,
  innerResult: undefined as ToolResult | undefined,
}));

vi.mock('../../../../src/kernel/adapters/tool/code/codeInterpreter.ts', () => ({
  CodeInterpreter: class {
    public async run(code: string, deps: CodeInterpreterDeps): Promise<CodeRunResult> {
      state.runs.push({ code, deps });
      if (state.inner !== undefined) state.innerResult = await deps.execute(state.inner);
      return state.result;
    }
  },
}));

const { CodeExecutorTool } = await import('../../../../src/kernel/adapters/tool/code/codeExecutorTool.ts');

const context: ToolContext = { sessionId: 'sess-code', workspaceRoot: process.cwd() };
const call = (args: Record<string, unknown>): ToolCall => ({ id: 'call-code', name: 'run_code', arguments: args });

const reset = (): void => {
  state.runs = [];
  state.result = { ok: true, output: 'done', calls: 0 };
  state.inner = undefined;
  state.innerResult = undefined;
};

test('工具定义：code 必填', () => {
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) },
  });
  assert.equal(tool.definition.name, 'run_code');
  assert.deepEqual(tool.definition.parameters.required, ['code']);
});

test('成功：原样回传 output（不带 error 字段）；code 参数缺省为空串', async () => {
  reset();
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) } as ToolPort,
  });
  const result = await tool.handle(call({}), context);
  assert.deepEqual(result, { callId: 'call-code', ok: true, output: 'done' });
  assert.equal(state.runs[0]?.code, '');
  assert.equal('timeoutMs' in (state.runs[0]?.deps ?? {}), false);
});

test('失败：output 同时进 error；空输出给兜底文案', async () => {
  reset();
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) },
  });
  state.result = { ok: false, output: 'SyntaxError: x', calls: 0 };
  const failed = await tool.handle(call({ code: 'x' }), context);
  assert.equal(failed.ok, false);
  assert.equal(failed.output, 'SyntaxError: x');
  assert.equal(failed.error, 'SyntaxError: x');

  state.result = { ok: false, output: '', calls: 0 };
  const empty = await tool.handle(call({ code: 'x' }), context);
  assert.equal(empty.error, 'run_code 执行失败（无输出）');
});

test('timeoutMs 显式注入（硬上限）透传给解释器', async () => {
  reset();
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) },
    timeoutMs: 1_234,
  });
  await tool.handle(call({ code: 'x' }), context);
  assert.equal(state.runs[0]?.deps.timeoutMs, 1_234);
});

test('程序内调用：默认拒绝 rollback / checkpoint / run_code（不进门禁）', async () => {
  reset();
  let gateCalls = 0;
  const tool = new CodeExecutorTool({
    gate: {
      gate: () => {
        gateCalls += 1;
        return Promise.resolve(undefined);
      },
    },
    tools: { name: 't', list: () => [], execute: () => Promise.resolve({ callId: '', ok: true }) },
  });
  for (const name of [TOOL_NAMES.rollback, TOOL_NAMES.checkpoint, TOOL_NAMES.runCode, TOOL_NAMES.runGoal, TOOL_NAMES.runWorkflow]) {
    state.inner = { id: 'inner', name, arguments: {} };
    await tool.handle(call({ code: 'x' }), context);
    assert.equal(state.innerResult?.ok, false, name);
    assert.match(String(state.innerResult?.error), /不得调用治理\/递归入口/);
  }
  assert.equal(gateCalls, 0);
});

test('程序内调用：自定义拒绝名单覆盖默认名单', async () => {
  reset();
  const executed: string[] = [];
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: {
      name: 't',
      list: () => [],
      execute: (inner) => {
        executed.push(inner.name);
        return Promise.resolve({ callId: inner.id, ok: true, output: 'ran' });
      },
    },
    deniedTools: ['blocked_tool'],
  });
  state.inner = { id: 'inner', name: TOOL_NAMES.rollback, arguments: {} };
  await tool.handle(call({ code: 'x' }), context);
  assert.deepEqual(executed, [TOOL_NAMES.rollback]);

  state.inner = { id: 'inner', name: 'blocked_tool', arguments: {} };
  await tool.handle(call({ code: 'x' }), context);
  assert.equal(state.innerResult?.ok, false);
});

test('程序内调用：门禁拒绝时回传门禁结果，不再调工具端口', async () => {
  reset();
  const executed: string[] = [];
  const denied: ToolResult = { callId: 'inner', ok: false, error: '需要审批' };
  const tool = new CodeExecutorTool({
    gate: { gate: (_inner, sessionId) => Promise.resolve(sessionId === 'sess-code' ? denied : undefined) },
    tools: {
      name: 't',
      list: () => [],
      execute: (inner) => {
        executed.push(inner.name);
        return Promise.resolve({ callId: inner.id, ok: true });
      },
    },
  });
  state.inner = { id: 'inner', name: 'read_file', arguments: { path: 'a' } };
  await tool.handle(call({ code: 'x' }), context);
  assert.deepEqual(state.innerResult, denied);
  assert.deepEqual(executed, []);
});

test('程序内调用：门禁放行 ⇒ 交给工具端口执行并回传结果', async () => {
  reset();
  const tool = new CodeExecutorTool({
    gate: { gate: () => Promise.resolve(undefined) },
    tools: {
      name: 't',
      list: () => [],
      execute: (inner) => Promise.resolve({ callId: inner.id, ok: true, output: `echo:${inner.name}` }),
    },
  });
  state.inner = { id: 'inner', name: 'read_file', arguments: { path: 'a' } };
  await tool.handle(call({ code: 'x' }), context);
  assert.deepEqual(state.innerResult, { callId: 'inner', ok: true, output: 'echo:read_file' });
});
