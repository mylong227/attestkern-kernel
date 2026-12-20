import assert from 'node:assert/strict';
import { testHost } from '../fixtures/testHost.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AgUiHttpServer, type AgUiAgentRunner } from '../../src/agui.ts';
import { ConfigFactory, Runtime, MemoryStorage, MockModel, SilentEventPort, AutoApproval, PassthroughSandbox } from '../../src/index.ts';
import { McpHttpAssembly } from '../../src/mcp.ts';

test('AG-UI authorizes the caller and thread before invoking its runner', async () => {
  let executed = 0;
  const run: AgUiAgentRunner = () => ({
    async *[Symbol.asyncIterator]() {
      executed += 1;
      yield {
        id: 'reply', type: 'assistant' as const, sessionId: 'alice-thread',
        timestamp: '2026-11-25T00:00:00Z', payload: { content: 'ok' },
      };
    },
  });
  const server = new AgUiHttpServer({
    run, token: 'service',
    authorize: (request, operation) =>
      request.headers['x-user'] === 'alice' && operation.sessionId === 'alice-thread',
  }, testHost);
  const port = await server.listen(0);
  try {
    for (const [user, expected] of [['bob', 403], ['alice', 200]] as const) {
      const response = await fetch(`http://127.0.0.1:${port}/agui/run`, {
        method: 'POST',
        headers: { authorization: 'Bearer service', 'content-type': 'application/json', 'x-user': user },
        body: JSON.stringify({ threadId: 'alice-thread' }),
      });
      assert.equal(response.status, expected);
      await response.text();
    }
    assert.equal(executed, 1);
  } finally {
    server.close();
  }
});

test('MCP rejects an entire unauthorized batch before dispatch through the assembly entry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'attestkern-mcp-authorization-'));
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot: directory, maxSteps: 2, model: new MockModel(), storage: new MemoryStorage(),
    events: new SilentEventPort(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  }));
  let decisions = 0;
  const server = McpHttpAssembly.create(runtime, {
    workspaceRoot: directory,
    http: {
      host: '127.0.0.1', port: 0, token: 'service',
      authorize: (request, operation) => {
        decisions += 1;
        return request.headers['x-user'] === 'alice' && operation.operation === 'initialize';
      },
    },
  });
  const address = await server.listen();
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer service', 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }]),
    });
    assert.equal(response.status, 403);
    await response.text();
    assert.equal(decisions, 1);
  } finally {
    await server.close();
    await runtime.dispose?.();
    await rm(directory, { recursive: true, force: true });
  }
});
