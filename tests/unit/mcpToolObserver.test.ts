/**
 * MCP serve 的裁决/结果观察者（R4/p03-4）。
 *
 * 旧行为：外部 MCP 客户端调 `write_file`/`shell` 会真实落盘/执行，但会话事件流既无
 * `tool_call` 也无 `tool_result`，审计链没有对应 decision —— `auditRecords` 契约承诺的
 * 「每次工具门禁裁决写一条 decision」对这条路径不成立（可审计回执链的侧门）。
 *
 * 本判据锁三件事：
 *  1. 注入观察者后，`tools/call` 的裁决与真实执行都被观察（含机读字段）；
 *  2. 拒绝/门禁异常不会漏掉裁决观察，且异常不被观察者吞掉；
 *  3. kernel 侧实现把观察落成 `tool_call` + 配对 `tool_result` + 审计链 decision。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { testHost } from '../fixtures/testHost.ts';

import type { McpServerOptions } from '../../src/contracts/ports/mcp/mcpServerOptions.ts';
import type {
  McpToolDecisionObservation,
  McpToolExecutionObservation,
  McpToolObserverPort,
} from '../../src/contracts/ports/mcp/mcpToolObserverPort.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../src/contracts/ports/runtime/eventPort.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { TOOL_ERROR_CODE } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import { McpToolObserverFactory } from '../../src/kernel/composition/mcpToolObserverFactory.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import { McpServer } from '../../src/protocols/mcp/mcpServer.ts';

/** 捕获出站消息的传输。 */
class CaptureTransport implements Transport {
  public readonly messages: RpcMessage[] = [];

  public send(message: RpcMessage): void {
    this.messages.push(message);
  }

  public onMessage(_callback: (message: RpcMessage) => void): void {}
}

/** 捕获事件的广播端口。 */
class RecordingEventPort implements EventPort {
  public readonly name = 'recording';
  public readonly events: SessionEvent[] = [];

  public emit(event: SessionEvent): void {
    this.events.push(event);
  }
}

/** 记账观察者。 */
class RecordingObserver implements McpToolObserverPort {
  public readonly decisions: McpToolDecisionObservation[] = [];
  public readonly executions: McpToolExecutionObservation[] = [];

  public decision(observation: McpToolDecisionObservation): void {
    this.decisions.push(observation);
  }

  public execution(observation: McpToolExecutionObservation): void {
    this.executions.push(observation);
  }
}

const TOOL_NAME = 'shell';

/** 工具端口：`mode` 控制成功/失败（失败带机读字段）。 */
const toolsOf = (mode: 'ok' | 'command-failed'): ToolPort => ({
  name: 'probe-tools',
  list: () => [{ name: TOOL_NAME, description: '探针', parameters: { type: 'object', properties: {} } }],
  execute: async (call) =>
    mode === 'ok'
      ? { callId: call.id, ok: true, output: 'ok' }
      : { callId: call.id, ok: false, error: 'exit 1', exitCode: 1 },
});

const optionsOf = (
  transport: Transport,
  tools: ToolPort,
  extra: Partial<McpServerOptions> = {},
): McpServerOptions => ({
  host: testHost,
  transport,
  tools,
  context: { sessionId: 'mcp-serve', workspaceRoot: '.' },
  ...extra,
});

/** 现代（2026-07-28）tools/call 请求体。 */
const callMessage = (id: number, name: string, args: Record<string, unknown>): RpcMessage => ({
  jsonrpc: '2.0',
  id,
  method: McpProtocol.METHOD_TOOLS_CALL,
  params: {
    name,
    arguments: args,
    _meta: {
      [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
      [McpProtocol.META_CLIENT_CAPABILITIES]: {},
    },
  },
});

test('工具未启动时仅上报错误码，不生成退出码，观察者抛出非 Error 也不影响返回', async () => {
  const transport = new CaptureTransport();
  const observer = new RecordingObserver();
  const tools: ToolPort = {
    ...toolsOf('ok'),
    execute: async (call) => ({ callId: call.id, ok: false, error: 'timeout', errorCode: TOOL_ERROR_CODE.timeout }),
  };
  const server = new McpServer(optionsOf(transport, tools, {
    toolObserver: {
      decision: () => { throw 'decision failed'; },
      execution: (event) => { observer.execution(event); throw 'execution failed'; },
    },
  }));
  await server.handle(callMessage(1, TOOL_NAME, {}));
  assert.deepEqual(observer.executions[0]?.machine, { errorCode: TOOL_ERROR_CODE.timeout });
  assert.equal((transport.messages.at(-1) as { result: { isError: boolean } }).result.isError, true);
});

test('R4/p03-4：tools/call 的裁决与执行都进观察者（含机读字段）', async () => {
  const transport = new CaptureTransport();
  const observer = new RecordingObserver();
  const server = new McpServer(optionsOf(transport, toolsOf('command-failed'), { toolObserver: observer }));
  await server.handle(callMessage(1, TOOL_NAME, { command: 'npm test' }));

  assert.equal(observer.decisions.length, 1, '每次调用恰一次裁决观察');
  assert.equal(observer.decisions[0]?.decision, 'allow');
  assert.equal(observer.decisions[0]?.toolName, TOOL_NAME);
  assert.equal(observer.decisions[0]?.sessionId, 'mcp-serve');
  assert.equal(observer.executions.length, 1, '真实执行必须被观察');
  assert.equal(observer.executions[0]?.ok, false);
  assert.equal(observer.executions[0]?.machine?.exitCode, 1, '机读退出码必须透传（metrics 据此判「命令失败≠工具故障」）');
  assert.deepEqual(observer.executions[0]?.args, { command: 'npm test' });
});

test('R4/p03-4：门禁拒绝记 deny；门禁抛错记 unavailable 且异常原样上抛', async () => {
  const denying = new RecordingObserver();
  const denyTransport = new CaptureTransport();
  const denyServer = new McpServer(
    optionsOf(denyTransport, toolsOf('ok'), {
      toolObserver: denying,
      gate: { gate: async (call) => ({ callId: call.id, ok: false, error: '策略拒绝（shell）' }) },
    }),
  );
  await denyServer.handle(callMessage(1, TOOL_NAME, {}));
  assert.equal(denying.decisions[0]?.decision, 'deny');
  assert.equal(denying.executions.length, 0, '被拒绝的调用不得记执行');

  const failing = new RecordingObserver();
  const failTransport = new CaptureTransport();
  const failServer = new McpServer(
    optionsOf(failTransport, toolsOf('ok'), {
      toolObserver: failing,
      gate: {
        gate: async () => {
          throw new Error('门禁服务挂了');
        },
      },
    }),
  );
  await failServer.handle(callMessage(2, TOOL_NAME, {}));
  assert.equal(failing.decisions[0]?.decision, 'unavailable', '门禁异常 = fail-closed 拒绝，与策略 deny 分开记录');
  assert.equal(failing.executions.length, 0);
  const response = failTransport.messages.at(-1) as { error?: { code?: number } };
  assert.equal(response.error?.code, McpProtocol.ERROR_INTERNAL, '门禁异常不得被观察者吞掉');
});

test('R4/p03-4：kernel 侧观察者把调用落成 tool_call + tool_result + 审计 decision', () => {
  const events = new RecordingEventPort();
  const observer = new McpToolObserverFactory().create({
    sessionId: 'mcp-serve',
    events,
    auditRecords: true,
  });
  observer.decision({
    sessionId: 'mcp-serve',
    callId: 'mcp-1',
    toolName: TOOL_NAME,
    decision: 'allow',
    at: new Date().toISOString(),
  });
  observer.execution({
    sessionId: 'mcp-serve',
    callId: 'mcp-1',
    toolName: TOOL_NAME,
    args: { command: 'npm test' },
    ok: false,
    error: 'exit 1',
    machine: { exitCode: 1 },
    at: new Date().toISOString(),
  });

  const audit = events.events.find((event) => event.type === 'audit');
  assert.ok(audit !== undefined, '审计链必须有对应 decision 记录');
  const record = (audit.payload as { record?: { kind?: string; toolCallId?: string; failClosed?: boolean } })
    .record;
  assert.equal(record?.kind, 'decision');
  assert.equal(record?.toolCallId, 'mcp-1');
  assert.equal(record?.failClosed, false);
  assert.equal((record as { observationOnly?: boolean }).observationOnly, true);
  assert.equal(observer.requiresDecisionAudit, true);

  const toolCall = events.events.find((event) => event.type === 'tool_call');
  assert.equal((toolCall?.payload as { name?: string }).name, TOOL_NAME);
  const toolResult = events.events.find((event) => event.type === 'tool_result');
  assert.equal((toolResult?.payload as { callId?: string }).callId, 'mcp-1');
  assert.equal((toolResult?.payload as { exitCode?: number }).exitCode, 1);
});

test('R39：MCP 强制审计写入失败时拒绝派发且不暴露内部异常', async () => {
  const transport = new CaptureTransport();
  let executions = 0;
  const tools: ToolPort = { ...toolsOf('ok'), execute: async call => {
    executions++;
    return { callId: call.id, ok: true };
  } };
  const server = new McpServer(optionsOf(transport, tools, { toolObserver: {
    requiresDecisionAudit: true,
    decision: () => { throw new Error('sensitive-field'); },
    execution: () => {},
  } }));
  await server.handle(callMessage(1, TOOL_NAME, {}));
  assert.equal(executions, 0);
  const response = transport.messages.at(-1);
  assert.ok(response && 'error' in response && response.error);
  assert.ok(!JSON.stringify(transport.messages).includes('sensitive-field'));
});

test('R4/p03-4：未注入观察者时保持旧行为（零事件、零审计）', async () => {
  const transport = new CaptureTransport();
  const server = new McpServer(optionsOf(transport, toolsOf('ok')));
  await server.handle(callMessage(1, TOOL_NAME, {}));
  const response = transport.messages.at(-1) as { result?: unknown };
  assert.ok(response.result !== undefined, '不注入观察者时调用照常成功（向后兼容）');
});

test('R4/p03-4：观察者自身抛错不中断工具调用（旁路坏了不能拖死主路径）', async () => {
  const transport = new CaptureTransport();
  const server = new McpServer(
    optionsOf(transport, toolsOf('ok'), {
      toolObserver: {
        decision: () => {
          throw new Error('observer boom');
        },
        execution: () => {
          throw new Error('observer boom');
        },
      },
    }),
  );
  await server.handle(callMessage(1, TOOL_NAME, {}));
  const response = transport.messages.at(-1) as { result?: unknown };
  assert.ok(response.result !== undefined, '观察者异常不得把成功调用变成失败');
});

test('R4/p03-4：auditRecords:false 只落会话事件，不伪造审计链 decision', () => {
  const events = new RecordingEventPort();
  const observer = new McpToolObserverFactory().create({
    sessionId: 'mcp-serve',
    events,
    auditRecords: false,
  });
  observer.decision({
    sessionId: 'mcp-serve',
    callId: 'mcp-2',
    toolName: TOOL_NAME,
    decision: 'allow',
    at: new Date().toISOString(),
  });
  observer.execution({
    sessionId: 'mcp-serve',
    callId: 'mcp-2',
    toolName: TOOL_NAME,
    args: {},
    ok: true,
    output: 'ok',
    at: new Date().toISOString(),
  });
  assert.equal(
    events.events.filter((event) => event.type === 'audit').length,
    0,
    '关闭审计时不得写 decision（如实不记录，不伪造）',
  );
  assert.equal(events.events.filter((event) => event.type === 'tool_call').length, 1);
  assert.equal(events.events.filter((event) => event.type === 'tool_result').length, 1);
});
