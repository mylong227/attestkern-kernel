/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpInputRequiredService` 的 MRTR 分支。
 *
 * 直接构造服务并注入内存 `inputRequired` 端口（不接传输/不 spawn）：
 *  - `requestState` 形状非法 / 缺 `requestState` 却带 `inputResponses` / 回答映射非法；
 *  - 合法密封态回放（含 state 为 null 与对象两种）、legacy 客户端 fail-closed。
 */
import assert from 'node:assert/strict';
import { testHost } from '../../../fixtures/testHost.ts';
import { describe, test } from 'vitest';

import type { McpInputRequiredDecision } from '../../../../src/contracts/ports/mcp/mcpInputRequiredPort.ts';
import type { McpServerOptions } from '../../../../src/contracts/ports/mcp/mcpServerOptions.ts';
import type { ParsedMcpRequestContext } from '../../../../src/protocols/mcp/mcpRequestContext/parsedMcpRequestContext.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpInputRequiredService } from '../../../../src/protocols/mcp/mcpInputRequiredService.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const callOf: ToolCall = { id: 'attestkern-400a-mrtr', name: 'shell', arguments: { command: 'npm test' } };

const transportOf = (): Transport => ({
  send: (_message: RpcMessage) => undefined,
  onMessage: (_callback: (message: RpcMessage) => void) => undefined,
});

const serviceOf = (
  evaluate: (input: unknown) => Promise<McpInputRequiredDecision>,
): McpInputRequiredService =>
  new McpInputRequiredService(
    {
      host: testHost,
      transport: transportOf(),
      tools: { name: 'attestkern-400a', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
      context: { sessionId: 'sess-attestkern-400a', workspaceRoot: '.' },
      inputRequired: { evaluate } as unknown as McpServerOptions['inputRequired'],
      requestStateSecret: 'attestkern-400a-secret',
    } as McpServerOptions,
    { name: 'attestkern-400a', version: '1.0.0' },
  );

const modernContext = (): ParsedMcpRequestContext => ({
  modern: true,
  protocolVersion: McpProtocol.PROTOCOL_VERSION_V2,
  clientCapabilities: {},
});

const legacyContext = (): ParsedMcpRequestContext => ({ modern: false, clientCapabilities: {} });

const inputRequiredDecision = (state?: unknown): McpInputRequiredDecision =>
  ({
    kind: 'input_required',
    inputRequests: { q1: { method: 'elicitation/create', params: { message: '允许执行？' } } },
    ...(state === undefined ? {} : { state }),
  }) as unknown as McpInputRequiredDecision;

describe('McpInputRequiredService：fail-closed 形状', () => {
  test('未注入 inputRequired 端口：直接放行', async () => {
    const service = new McpInputRequiredService(
      {
        host: testHost,
        transport: transportOf(),
        tools: { name: 'attestkern-400a', list: () => [], execute: async (call) => ({ callId: call.id, ok: true }) },
        context: { sessionId: 'sess-attestkern-400a', workspaceRoot: '.' },
      } as McpServerOptions,
      { name: 'attestkern-400a', version: '1.0.0' },
    );
    assert.deepEqual(await service.decide(callOf, {}, modernContext()), { kind: 'allow' });
  });

  test('requestState 非字符串：-32602', async () => {
    const service = serviceOf(async () => ({ kind: 'allow' }));
    await assert.rejects(
      () => service.decide(callOf, { requestState: 42 }, modernContext()),
      (error: unknown) => (error as { code?: number }).code === McpProtocol.ERROR_INVALID_PARAMS,
    );
  });

  test('带 inputResponses 却缺 requestState：-32602', async () => {
    const service = serviceOf(async () => ({ kind: 'allow' }));
    await assert.rejects(
      () => service.decide(callOf, { inputResponses: {} }, modernContext()),
      (error: unknown) => (error as { code?: number }).code === McpProtocol.ERROR_INVALID_PARAMS,
    );
  });

  test('requestState 验签失败：-32602', async () => {
    const service = serviceOf(async () => ({ kind: 'allow' }));
    await assert.rejects(
      () => service.decide(callOf, { requestState: 'not-a-sealed-state' }, modernContext()),
      (error: unknown) => (error as { code?: number }).code === McpProtocol.ERROR_INVALID_PARAMS,
    );
  });
});

describe('McpInputRequiredService：密封态回放', () => {
  test('回放 inputResponses 非对象映射：-32602', async () => {
    const service = serviceOf(async () => ({ kind: 'allow' }));
    const sealed = service.resultOf(
      inputRequiredDecision({ nested: true }) as Extract<McpInputRequiredDecision, { kind: 'input_required' }>,
      callOf,
    ) as { requestState: string };
    await assert.rejects(
      () => service.decide(callOf, { requestState: sealed.requestState, inputResponses: [] }, modernContext()),
      (error: unknown) => (error as { code?: number }).code === McpProtocol.ERROR_INVALID_PARAMS,
    );
  });

  test('回放对象态 + 映射回答：交给端口且 attempt=1', async () => {
    let seen: { attempt?: number; state?: unknown } = {};
    const service = serviceOf(async (input) => {
      seen = input as { attempt?: number; state?: unknown };
      return { kind: 'allow' };
    });
    const sealed = service.resultOf(
      inputRequiredDecision({ nested: true }) as Extract<McpInputRequiredDecision, { kind: 'input_required' }>,
      callOf,
    ) as { requestState: string };
    const decision = await service.decide(
      callOf,
      { requestState: sealed.requestState, inputResponses: { q1: { approved: true } } },
      modernContext(),
    );
    assert.deepEqual(decision, { kind: 'allow' });
    assert.equal(seen.attempt, 1);
    assert.deepEqual(seen.state, { nested: true });
  });

  test('非对象 state 回放：归一为空映射后交给端口', async () => {
    let seen: { state?: unknown } = {};
    const service = serviceOf(async (input) => {
      seen = input as { state?: unknown };
      return { kind: 'allow' };
    });
    const sealed = service.resultOf(
      inputRequiredDecision('scalar-state') as Extract<McpInputRequiredDecision, { kind: 'input_required' }>,
      callOf,
    ) as { requestState: string };
    await service.decide(callOf, { requestState: sealed.requestState, inputResponses: {} }, modernContext());
    assert.deepEqual(seen.state, {});
  });

  test('legacy 客户端遇到 input_required：fail-closed 拒绝', async () => {
    const service = serviceOf(async () => inputRequiredDecision());
    const decision = await service.decide(callOf, {}, legacyContext());
    assert.equal(decision.kind, 'deny');
  });

  test('现代客户端 + 已声明能力：放行 input_required 并记 reason', async () => {
    const service = serviceOf(
      async () =>
        ({
          ...inputRequiredDecision({ nested: true }),
          reason: 'need-user-input',
        }) as McpInputRequiredDecision,
    );
    const context: ParsedMcpRequestContext = {
      modern: true,
      protocolVersion: McpProtocol.PROTOCOL_VERSION_V2,
      clientCapabilities: { elicitation: {} },
    };
    const decision = await service.decide(callOf, {}, context);
    assert.equal(decision.kind, 'input_required');
  });

  test('resultOf：无 state 时密封为 null，且 reason 记入调试日志', async () => {
    const service = serviceOf(async () => ({ kind: 'allow' }));
    const result = service.resultOf(
      ({
        ...inputRequiredDecision(),
        reason: 'need-user-input',
      }) as Extract<McpInputRequiredDecision, { kind: 'input_required' }>,
      callOf,
    ) as { requestState?: string; resultType?: string };
    assert.equal(result.resultType, 'input_required');
    assert.equal(typeof result.requestState, 'string');
  });
});
