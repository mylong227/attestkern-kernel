/**
 * 契约测试：MCP MRTR（`input_required`）经公开子路径**真正接线**（M9 接线审计）。
 *
 * 背景：2026-07-28 服务端的 MRTR 机制（`requestState` 密封 / live handler / 能力校验）
 * 早已实现，但 `McpHttpAssembly` 没有 `inputRequired` 注入点，公开面里的服务端
 * **永远不会**发出 `input_required`——「声明了 MRTR 但没接线」的典型形态。
 *
 * 本文件只经 `@attestkern/kernel/mcp` 子路径装配，钉死两条：
 *  1. 注入 `McpCompositeInputHandler([McpAskUserInputHandler])` 后：
 *     首次 tools/call 返回 `input_required` + `requestState`，带 `inputResponses` 重试
 *     即拿到答案（handler 直接 respond，不再执行原工具）；
 *  2. 不注入时保持旧行为：同一请求直接执行工具（legacy 兼容不被静默改变）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { ToolPort } from '../../src/index.ts';
import { AutoApproval, ConfigFactory, MemoryStorage, MockModel, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
import {
  McpAskUserInputHandler,
  McpCompositeInputHandler,
  McpHttpAssembly,
  type McpInputRequiredPort,
} from '../../src/mcp.ts';

const PROTOCOL = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': PROTOCOL,
  'io.modelcontextprotocol/clientCapabilities': { elicitation: {} },
  'io.modelcontextprotocol/clientInfo': { name: 'attestkern-mrtr-test', version: '0' },
};
const HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json',
  'mcp-protocol-version': PROTOCOL,
  'mcp-method': 'tools/call',
  'mcp-name': 'ask_user',
};

/** 记录实际执行次数的工具面：MRTR 命中时它**不该**被调用。 */
const probeTools = (): { tools: ToolPort; executions: () => number } => {
  let executed = 0;
  const tools: ToolPort = {
    name: 'mrtr-probe',
    list: () => [
      {
        name: 'ask_user',
        description: '向用户提问（MRTR 探针）',
        parameters: { type: 'object', properties: {} },
      },
    ],
    execute: async (call) => {
      executed += 1;
      return { callId: call.id, ok: true, output: 'tool-executed' };
    },
  };
  return { tools, executions: () => executed };
}

const post = async (
  port: number,
  id: number,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const response = await fetch(`http://127.0.0.1:${String(port)}/mcp`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }),
  });
  assert.equal(response.status, 200, `tools/call 应回 200（读到 ${String(response.status)}）`);
  return (await response.json()) as Record<string, unknown>;
}

test('m9-wiring-mcp-mrtr：input_required 往返经公开装配面闭环', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-mcp-mrtr-'));
  const { tools, executions } = probeTools();
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const handlers: readonly McpInputRequiredPort[] = [new McpAskUserInputHandler()];
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
      inputRequired: new McpCompositeInputHandler(handlers),
    });
    const address = await server.listen();
    try {
      const args = {
        questions: [{ id: 'q1', question: '继续吗？', header: '确认', options: [{ label: '是' }, { label: '否' }] }],
      };

      // 第一轮：服务端必须回 input_required，而不是执行工具（或静默放行）。
      const first = await post(address.port, 1, { name: 'ask_user', arguments: args, _meta: META });
      const firstResult = first['result'] as Record<string, unknown> | undefined;
      assert.equal(firstResult?.['resultType'], 'input_required', 'MRTR 应返回 input_required');
      assert.ok(
        typeof firstResult?.['requestState'] === 'string' &&
          (firstResult['requestState'] as string).length > 0,
        'input_required 必须带密封的 requestState',
      );
      const inputRequests = firstResult?.['inputRequests'] as Record<string, unknown> | undefined;
      assert.ok(inputRequests?.['q1'] !== undefined, 'inputRequests 应包含问题 id q1');
      assert.equal(executions(), 0, '首轮不得执行原工具');

      // 第二轮：带 requestState + inputResponses 重试 ⇒ handler 直接 respond。
      const second = await post(address.port, 2, {
        name: 'ask_user',
        arguments: args,
        requestState: firstResult?.['requestState'],
        inputResponses: { q1: { action: 'accept', content: { answer: '是' } } },
        _meta: META,
      });
      const secondResult = second['result'] as
        | { content?: readonly { text?: string }[]; isError?: boolean; resultType?: string }
        | undefined;
      assert.notEqual(secondResult?.resultType, 'input_required', '重试后不应再要求输入');
      assert.equal(secondResult?.isError, false);
      const text = secondResult?.content?.[0]?.text ?? '';
      assert.deepEqual(JSON.parse(text), { answers: { q1: '是' } });
      assert.equal(executions(), 0, 'MRTR 回答路径不执行原工具（handler 直接产出结果）');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('m9-wiring-mcp-mrtr-default：未注入 inputRequired 时保持旧行为（直接执行工具）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-mcp-mrtr-off-'));
  const { tools, executions } = probeTools();
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
    });
    const address = await server.listen();
    try {
      const body = await post(address.port, 3, {
        name: 'ask_user',
        arguments: { questions: [{ id: 'q1', question: '继续吗？' }] },
        _meta: META,
      });
      const result = body['result'] as
        | { content?: readonly { text?: string }[]; resultType?: string }
        | undefined;
      assert.notEqual(result?.resultType, 'input_required', '未注入 handler 时不得凭空产生 input_required');
      assert.equal(result?.content?.[0]?.text, 'tool-executed');
      assert.equal(executions(), 1, '未注入 handler 时应走原工具（旧行为）');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('m43-cta-header：mcp-ctx-isolation HTTP 头注入 _meta 并参与服务端校验', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-mcp-cta-header-'));
  const { tools, executions } = probeTools();
  let captured: unknown;
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const server = McpHttpAssembly.create(runtime, {
      workspaceRoot,
      http: { host: '127.0.0.1', port: 0 },
      tools,
      cta: {
        verify: ({ attestation }) => {
          captured = attestation;
          return { ok: true };
        },
      },
    });
    const address = await server.listen();
    try {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: {
          ...HEADERS,
          'mcp-ctx-isolation': JSON.stringify({
            ctaVersion: '1.0',
            taintLatticeLevel: 'TRUSTED_ONLY',
          }),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'ask_user',
            arguments: { questions: [{ id: 'q1', question: '继续吗？' }] },
            _meta: META,
          },
        }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(captured, {
        ctaVersion: '1.0',
        taintLatticeLevel: 'TRUSTED_ONLY',
      });
      assert.equal(executions(), 1);

      const bad = await fetch(`http://127.0.0.1:${String(address.port)}/mcp`, {
        method: 'POST',
        headers: { ...HEADERS, 'mcp-ctx-isolation': 'not-json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'ask_user', arguments: {}, _meta: META },
        }),
      });
      assert.equal(bad.status, 400);
      assert.equal(executions(), 1, '坏头必须拒绝且不执行工具');
    } finally {
      await server.close();
    }
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
