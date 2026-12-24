import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { McpClientPort } from '../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpCallToolResult } from '../../src/contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpTaskRecord } from '../../src/contracts/ports/mcp/mcpTaskPort.ts';
import type { ResumeCommand } from '../../src/contracts/ports/runtime/agent/resumeCommand.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import { ApprovalSuspendedError } from '../../src/contracts/errors/approvalSuspendedError.ts';
import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { McpTaskDriver } from '../../src/protocols/mcp/mcpTaskDriver.ts';
import { testHost } from '../fixtures/testHost.ts';

const context = (signal?: AbortSignal): ToolContext => ({
  sessionId: 'sess-mcp-task',
  workspaceRoot: '/workspace',
  ...(signal === undefined ? {} : { signal }),
});

const baseClient = (): McpClientPort => ({
  initialize: async () => ({ protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 'srv', version: '1' } }),
  listTools: async () => [],
  callTool: async () => ({ content: [], isError: false }),
  listResources: async () => [],
  readResource: async (uri) => ({ uri, text: '' }),
  listPrompts: async () => [],
  getPrompt: async () => '',
  ping: async () => true,
  close: () => undefined,
});

const terminal = (status: McpTaskRecord['status'], extra: Partial<McpTaskRecord> = {}): McpTaskRecord => ({
  taskId: 'task-1',
  status,
  ...extra,
});

const taskResult = (task: McpTaskRecord): McpCallToolResult => ({
  content: [],
  isError: false,
  task,
});

const request = { name: 'remote', args: { value: 1 } };

const restoredCommand = (
  inputRequests: Readonly<Record<string, unknown>>,
  digest = PendingRequestFactory.digestOf(inputRequests),
): ResumeCommand & { readonly continuation: Readonly<Record<string, unknown>> } => ({
  requestId: 'call-restore',
  action: 'override',
  resumeToken: 'resume-token',
  overrideArgs: { inputResponses: { answer: 'yes' } },
  continuation: {
    protocol: 'mcp-task',
    taskId: 'task-restore',
    inputDigest: digest,
    inputRequests,
  },
});

test('McpTaskDriver：普通结果直接返回，空任务缺 getTask 时 fail-closed', async () => {
  const signal = new AbortController().signal;
  let seenSignal: AbortSignal | undefined;
  let seenName = '';
  const plain = await McpTaskDriver.call({
    ...baseClient(),
    callTool: async (name, _args, _ctx, passedSignal) => {
      seenName = name;
      seenSignal = passedSignal;
      return { content: [{ type: 'text', text: 'ok' }], isError: false };
    },
  }, request, context(signal), testHost);
  assert.equal(plain.content[0]?.text, 'ok');
  assert.equal(seenName, 'remote');
  assert.equal(seenSignal, signal);

  await assert.rejects(McpTaskDriver.call({
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
  }, request, context(), testHost), (error: unknown) =>
    (error as { readonly code?: unknown }).code === ErrorCode.NOT_SUPPORTED);
});

test('McpTaskDriver：失败终态与非合法最终结果均 fail-closed，完成态经输出校验后归一', async () => {
  const failed = await McpTaskDriver.call({
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
    getTask: async () => terminal('failed', { error: { code: -1, message: 'remote failed' } }),
  }, request, context(), testHost);
  assert.equal(failed.isError, true);
  assert.equal(failed.content[0]?.text, 'remote failed');

  const failedWithoutMessage = await McpTaskDriver.call({
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
    getTask: async () => terminal('cancelled'),
  }, request, context(), testHost);
  assert.equal(failedWithoutMessage.content[0]?.text, 'MCP task cancelled');

  await assert.rejects(McpTaskDriver.call({
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
    getTask: async () => terminal('completed', { result: null }),
  }, request, context(), testHost), (error: unknown) =>
    (error as { readonly code?: unknown }).code === ErrorCode.INVALID_ARGUMENT);

  let validated = 0;
  const completed = await McpTaskDriver.call({
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
    getTask: async () => terminal('completed', {
      result: { content: [{ type: 'text', text: 'done' }], isError: false, structuredContent: { ok: true } },
    }),
    validateToolResult: (name, result) => {
      validated += 1;
      assert.equal(name, 'remote');
      assert.deepEqual(result, { content: [{ type: 'text', text: 'done' }], isError: false, structuredContent: { ok: true } });
    },
  }, request, context(), testHost);
  assert.equal(validated, 1);
  assert.equal(completed.isError, false);
  assert.equal(completed.content[0]?.text, 'done');
  assert.deepEqual(completed.structuredContent, { ok: true });
});

test('McpTaskDriver：输入挂起支持首次挂起与已认证恢复，漂移输入拒绝', async () => {
  const input = { confirm: { prompt: '继续？' } };
  const suspendedClient: McpClientPort = {
    ...baseClient(),
    callTool: async () => taskResult({ taskId: 'task-input', status: 'working' }),
    getTask: async () => ({ taskId: 'task-input', status: 'input_required', inputRequests: input }),
    updateTask: async () => terminal('completed', { result: { content: [], isError: false } }),
  };

  await assert.rejects(
    McpTaskDriver.call(suspendedClient, request, context(), testHost),
    (error: unknown) => (error as { readonly code?: unknown }).code === ErrorCode.NOT_CONFIGURED,
  );

  try {
    await AgentResumeGate.withTool(
      { id: 'call-input', name: 'remote', arguments: request.args },
      'sess-mcp-task',
      async () => McpTaskDriver.call(suspendedClient, request, context(), testHost),
    );
    assert.fail('输入挂起必须抛 ApprovalSuspendedError');
  } catch (error) {
    assert.equal(ApprovalSuspendedError.is(error), true);
    const pending = (error as ApprovalSuspendedError).pendingRequest;
    assert.equal(pending.kind, 'task_input');
    const continuation = pending.continuation as Record<string, unknown>;
    assert.equal(continuation['protocol'], 'mcp-task');
    assert.equal(continuation['taskId'], 'task-input');
    assert.equal(continuation['inputDigest'], PendingRequestFactory.digestOf(input));
  }

  let initialCalls = 0;
  let updatedResponses: unknown;
  const restoredClient: McpClientPort = {
    ...baseClient(),
    callTool: async () => {
      initialCalls += 1;
      return taskResult(terminal('working'));
    },
    getTask: async () => ({ taskId: 'task-restore', status: 'input_required', inputRequests: input }),
    updateTask: async (_id, responses) => {
      updatedResponses = responses;
      return terminal('completed', { result: { content: [{ type: 'text', text: 'resumed' }], isError: false } });
    },
  };
  const command = restoredCommand(input);
  const restored = await AgentResumeGate.run('sess-mcp-task', [command], () =>
    AgentResumeGate.withTool(
      { id: 'call-restore:override', name: 'remote', arguments: request.args },
      'sess-mcp-task',
      async () => McpTaskDriver.call(restoredClient, request, context(), testHost),
    ));
  assert.equal(initialCalls, 0);
  assert.deepEqual(updatedResponses, { answer: 'yes' });
  assert.equal(restored.content[0]?.text, 'resumed');

  const drifted = restoredCommand(input, '0'.repeat(64));
  await assert.rejects(AgentResumeGate.run('sess-mcp-task', [drifted], () =>
    AgentResumeGate.withTool(
      { id: 'call-restore:override', name: 'remote', arguments: request.args },
      'sess-mcp-task',
      async () => McpTaskDriver.call(restoredClient, request, context(), testHost),
    )), (error: unknown) => (error as { readonly code?: unknown }).code === ErrorCode.RESUME_INVALID);
});

test('McpTaskDriver：取消时尽力取消远端任务并保留原错误', async () => {
  const controller = new AbortController();
  controller.abort('user');
  let cancelled = 0;
  const client: McpClientPort = {
    ...baseClient(),
    callTool: async () => taskResult(terminal('working')),
    getTask: async (_id, signal) => {
      assert.equal(signal, controller.signal);
      return terminal('working');
    },
    cancelTask: async (id) => {
      assert.equal(id, 'task-1');
      cancelled += 1;
      throw new Error('cancel endpoint down');
    },
  };
  await assert.rejects(McpTaskDriver.call(client, request, context(controller.signal), testHost), /取消/u);
  await Promise.resolve();
  assert.equal(cancelled, 1);

  let syncCancelled = 0;
  const syncThrowing = {
    ...client,
    cancelTask: (): Promise<McpTaskRecord | undefined> => {
      syncCancelled += 1;
      throw new Error('cancel sync failure');
    },
  };
  await assert.rejects(McpTaskDriver.call(syncThrowing, request, context(controller.signal), testHost), /取消/u);
  assert.equal(syncCancelled, 1);
});
