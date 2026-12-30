import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'vitest';
import { Agent, ConfigFactory, MemoryStorage, Runtime } from '../../src/index.ts';
import { AcpServer, AcpStdioTransport, AgentAcpSession } from '../../src/protocols/acp/index.ts';

test('ACP 双向 JSON-RPC 流完成协商、建会、提示、续跑和关闭，更新归属同一真实内核会话', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-acp-'));
  const storage = new MemoryStorage();
  const model = { name: 'acp-probe', generate: async () => ({ text: 'confirmed' }) };
  const hostRuntime = await Runtime.createRuntime(ConfigFactory.build({ workspaceRoot, storage, model, maxSteps: 2 }));
  const host = hostRuntime.host;
  assert.ok(host);
  const requests = new PassThrough();
  const responses = new PassThrough();
  const client = new AcpStdioTransport(responses, requests, host.log);
  const transport = new AcpStdioTransport(requests, responses, host.log);
  const sessions: Array<typeof hostRuntime> = [];
  const server = new AcpServer({
    transport,
    sessionFactory: async ({ sessionId, cwd, events, approvals, userResponder }) => {
      const runtime = await Runtime.createRuntime(ConfigFactory.build({
        workspaceRoot: cwd, events, approvals, userResponder, model, storage, maxSteps: 2,
      }));
      sessions.push(runtime);
      return new AgentAcpSession(new Agent(runtime), sessionId);
    },
  }, host);
  const running = server.run();
  const updates: unknown[] = [];
  let id = 0;
  const exchange = async (method: string, params: Record<string, unknown>) => {
    const messageId = ++id;
    const result = Promise.withResolvers<unknown>();
    const timer = setTimeout(() => result.reject(new Error(method)), 5_000);
    client.onMessage(message => {
      if ('method' in message) {
        if (message.method === 'session/update') updates.push(message.params);
      } else if (message.id === messageId) {
        if ('error' in message) result.reject(message.error);
        else result.resolve(message.result);
      }
    });
    try {
      client.send({ jsonrpc: '2.0', id: messageId, method, params });
      return await result.promise;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const init = await exchange('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.ok(init && typeof init === 'object' && 'protocolVersion' in init);
    assert.equal(init.protocolVersion, 1);
    const opened = await exchange('session/new', { cwd: workspaceRoot, mcpServers: [] });
    assert.ok(opened && typeof opened === 'object' && 'sessionId' in opened);
    const { sessionId } = opened;
    assert.ok(typeof sessionId === 'string' && sessionId.length);
    for (const text of ['first', 'second']) {
      const result = await exchange('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
      assert.deepEqual(result, { stopReason: 'end_turn' });
    }
    assert.equal(sessions.length, 1);
    assert.ok(updates.length > 0);
    for (const update of updates) {
      assert.ok(update && typeof update === 'object' && 'sessionId' in update);
      assert.equal(update.sessionId, sessionId);
    }
    assert.equal((await storage.load(sessionId)).filter(event => event.type === 'user').length, 2);
    const reference = { sessionId, cwd: workspaceRoot, mcpServers: [] };
    const before = updates.length;
    assert.deepEqual(await exchange('session/resume', reference), {});
    assert.equal(updates.length, before);
    assert.deepEqual(await exchange('session/load', reference), {});
    const replay = updates.slice(before);
    assert.equal(replay.filter(event => JSON.stringify(event).includes('user_message_chunk')).length, 2);
    const listing = await exchange('session/list', {});
    assert.ok(JSON.stringify(listing).includes(sessionId));
    assert.equal((await storage.load(sessionId)).filter(event => event.type === 'user').length, 2);
    assert.deepEqual(await exchange('session/close', { sessionId }), {});
  } finally {
    client.close();
    server.close();
    requests.destroy();
    responses.destroy();
    await running;
    for (const runtime of [...sessions, hostRuntime]) await runtime.dispose?.();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
