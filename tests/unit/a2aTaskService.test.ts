import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test, vi } from 'vitest';
import { setImmediate } from 'node:timers/promises';
import { httpProbe } from '../fixtures/httpServerProbe.ts';
vi.mock('node:http', async () => (await import('../fixtures/httpServerProbe.ts')).httpProbe.module);
import { A2aCardVerifier } from '../../src/protocols/a2a/a2aCardVerifier.ts';
import type { A2aAgentCard } from '../../src/contracts/ports/a2aAgentCard.ts';
import type { AgentPort } from '../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { A2aTask } from '../../src/protocols/a2a/a2aTask.ts';
import { A2aTaskService } from '../../src/protocols/a2a/a2aTaskService.ts';
import { A2aHttpServer } from '../../src/protocols/a2a/a2aHttpServer.ts';

import type { A2aServerDefaults } from '../../src/contracts/ports/a2aServerDefaults.ts';

const DEFAULTS: A2aServerDefaults = {
  host: '127.0.0.1', port: 0, maxBodyBytes: 1048576, maxTasks: 1000, requestTimeoutMs: 30000,
};

const context = { tenant: 'a' };
const message = { messageId: 'u', role: 'ROLE_USER', parts: [{ text: 'test' }] };
const completed: AgentResult = { persisted: true, sessionId: 's', steps: 1, events: [], finalText: 'done' };

class TaskAgent implements AgentPort {
  public readonly cancelled: string[] = [];
  public constructor(public runTask: AgentPort['runTask'] = async () => completed) {}
  public async resumeSuspended(): Promise<AgentResult> { return completed; }
  public async resume(): Promise<AgentResult> { return completed; }
  public async fork(): Promise<AgentResult> { return completed; }
  public async replay(): Promise<[]> { return []; }
  public async eventsOf(): Promise<[]> { return []; }
  public cancelCurrentRun(_reason?: Parameters<AgentPort['cancelCurrentRun']>[0], id?: string): void {
    if (id) this.cancelled.push(id);
  }
}

test('A2A 非法消息、分页和未声明能力返回对应错误码，关闭后拒绝新请求', async () => {
  const service = new A2aTaskService(new TaskAgent(), 1, testHost);
  for (const [method, params, rpcCode] of [
    ['GetTask', { id: 1 }, -32602], ['GetTask', { id: 'x', historyLength: -1 }, -32602],
    ['ListTasks', { pageSize: 0 }, -32602], ['ListTasks', { pageSize: 101 }, -32602],
    ['ListTasks', { pageToken: '-1' }, -32602], ['GetPushNotificationConfig', {}, -32003],
    ['SubscribeToTask', {}, -32004], ['SendMessage', {}, -32602],
    ['SendMessage', { message: { ...message, parts: [] } }, -32602],
    ['SendMessage', { message, configuration: { returnImmediately: 1 } }, -32602],
  ] as const) {
    await assert.rejects(service.call(method, params, context), { rpcCode });
  }
  for (const part of [{}, { text: ' ' }, { text: 'a', data: {} }, { data: {} }]) {
    await assert.rejects(service.call('SendMessage', { message: { ...message, parts: [part] } }, context),
      { rpcCode: -32005 });
  }
  service.close();
  await assert.rejects(service.call('ListTasks', {}, context), { rpcCode: -32603 });
});

test('A2A 未落盘的挂起结果不能宣称可继续，也不下发恢复请求', async () => {
  const agent = new TaskAgent(async () => ({ ...completed, interrupted: true, persisted: false }));
  const service = new A2aTaskService(agent, 2, testHost);
  try {
    const response = await service.call('SendMessage', { message }, context) as { task: A2aTask };
    assert.equal(response.task.status.state, 'TASK_STATE_FAILED');
    assert.deepEqual(response.task.metadata?.['pendingRequests'], []);
  } finally { service.close(); }
});

test('A2A 按租户、上下文和状态分页，快照裁剪不污染任务历史', async () => {
  const agent = new TaskAgent();
  const service = new A2aTaskService(agent, 5, testHost);
  const controller = new AbortController();
  const send = (contextId: string, tenant = 'a') => service.call('SendMessage',
    { message: { ...message, contextId } }, { tenant, signal: controller.signal }) as Promise<{ task: A2aTask }>;
  const { task } = await send('x');
  await send('x');
  await send('y');
  await send('x', 'b');
  agent.runTask = async () => ({ ...completed, aborted: true, finalText: undefined });
  await send('x');
  controller.abort();
  assert.deepEqual(agent.cancelled, []);
  const filter = { pageSize: 1, contextId: 'x', status: 'TASK_STATE_COMPLETED', historyLength: 0 };
  const page = await service.call('ListTasks', filter, context) as { totalSize: number; tasks: A2aTask[]; nextPageToken: string };
  assert.equal(page.totalSize, 2);
  assert.equal(page.nextPageToken, '1');
  assert.deepEqual(page.tasks[0]?.history, []);
  const next = await service.call('ListTasks', { ...filter, pageToken: '1', historyLength: 1 }, context) as typeof page;
  assert.equal(next.nextPageToken, '');
  assert.equal(next.tasks[0]?.history.length, 1);
  assert.deepEqual(await service.call('GetTask', { id: task.id }, context), task);
  await assert.rejects(service.call('CancelTask', { id: task.id }, context), { rpcCode: -32002 });
  await assert.rejects(service.call('SendMessage', { message: { ...message, taskId: task.id } }, context),
    { rpcCode: -32004 });
  service.close();
});

test('A2A 恢复只接受相同上下文与完整裁决，失败任务可回收', async () => {
  const agent = new TaskAgent(async () => ({ ...completed, interrupted: true }));
  const service = new A2aTaskService(agent, 1, testHost);
  const { task } = await service.call('SendMessage', { message }, context) as { task: A2aTask };
  const resume = { ...message, taskId: task.id };
  for (const invalid of [resume, { ...resume, contextId: 'other' }]) {
    await assert.rejects(service.call('SendMessage', { message: invalid }, context), { rpcCode: -32602 });
  }
  const commands = [{ requestId: 'r', resumeToken: 't', action: 'approve' }];
  const result = await service.call('SendMessage', {
    message: { ...resume, contextId: task.contextId, parts: [{ data: { resumeCommands: commands } }] },
  }, context) as { task: A2aTask };
  assert.equal(result.task.status.state, 'TASK_STATE_COMPLETED');
  agent.runTask = async () => Promise.reject(new Error('offline'));
  const failed = await service.call('SendMessage', { message }, context) as { task: A2aTask };
  assert.equal(failed.task.status.state, 'TASK_STATE_FAILED');
  agent.runTask = async () => ({ ...completed, persisted: false });
  const next = await service.call('SendMessage', { message }, context) as { task: A2aTask };
  assert.equal(next.task.status.state, 'TASK_STATE_FAILED');
  service.close();
});

test('A2A 达到容量时不抢占活动任务，完成后才可淘汰', async () => {
  const pending = Promise.withResolvers<AgentResult>();
  const agent = new TaskAgent(() => pending.promise);
  const service = new A2aTaskService(agent, 1, testHost);
  const start = () => service.call('SendMessage', { message, configuration: { returnImmediately: true } }, context);
  try {
    const { task } = await start() as { task: A2aTask };
    await assert.rejects(start(), { rpcCode: -32603 });
    await service.call('CancelTask', { id: task.id }, context);
    const replacement = await start() as { task: A2aTask };
    assert.notEqual(replacement.task.id, task.id);
    await assert.rejects(service.call('GetTask', { id: task.id }, context), { rpcCode: -32001 });
  } finally {
    service.close();
    pending.resolve(completed);
  }
});

test('A2A 断连、重复取消和关闭只取消仍在进行的任务', async () => {
  const pending = Promise.withResolvers<AgentResult>();
  const agent = new TaskAgent(() => pending.promise);
  const service = new A2aTaskService(agent, 3, testHost);
  const send = (signal?: AbortSignal) => service.call('SendMessage', { message, configuration: { returnImmediately: true } },
    { ...context, signal }) as Promise<{ task: A2aTask }>;
  const first = await send(AbortSignal.abort());
  assert.equal(first.task.status.state, 'TASK_STATE_CANCELED');
  const controller = new AbortController();
  const second = await send(controller.signal);
  await service.call('CancelTask', { id: second.task.id }, context);
  controller.abort();
  assert.deepEqual(agent.cancelled, [first.task.id, second.task.id]);
  pending.resolve(completed);
  await pending.promise;
  const current = await service.call('GetTask', { id: first.task.id }, context) as A2aTask;
  assert.equal(current.status.state, 'TASK_STATE_CANCELED');
  const last = Promise.withResolvers<AgentResult>();
  agent.runTask = () => last.promise;
  const active = await send();
  service.close();
  last.reject(new Error('closed'));
  assert.ok(agent.cancelled.includes(active.task.id));
});

test('A2A 启动期间关闭或端口冲突，不遗留监听器', async () => {
  const agent = new TaskAgent();
  const pending = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 0 });
  const startup = pending.listen();
  await pending.close();
  await assert.rejects(startup, /正在关闭/);
  const server = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 0 });
  try {
    const port = Number(new URL(await server.listen()).port);
    const conflict = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port });
    await assert.rejects(conflict.listen(), { code: 'EADDRINUSE' });
    await conflict.close();
  } finally {
    await server.close();
  }
});

test('A2A 自定义卡片通过签名检查后仍须与实际端点和服务能力相符', async () => {
  const agent = new TaskAgent();
  const source = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 0 });
  let value: A2aAgentCard;
  try {
    const response = await fetch(new URL('/.well-known/agent-card.json', await source.listen()));
    value = await response.json() as A2aAgentCard;
  } finally {
    await source.close();
  }
  const verified = vi.spyOn(A2aCardVerifier, 'verify');
  try {
    for (const capability of ['wrong-url', 'streaming', 'pushNotifications', 'extendedAgentCard']) {
      const server = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 0, card: { value, trustedSpki: 'fixture' } });
      verified.mockImplementationOnce(async () => ({
        ...value,
        supportedInterfaces: value.supportedInterfaces.map((entry) => ({
          ...entry, url: capability === 'wrong-url' ? 'http://127.0.0.1/wrong' : server.url,
        })),
        capabilities: capability === 'wrong-url' ? {} : { [capability]: true },
      }));
      await assert.rejects(server.listen(), capability === 'wrong-url' ? /实际 JSONRPC 端点/ : /可选能力/);
      await server.close();
    }
  } finally {
    verified.mockRestore();
  }
});

test('A2A 关闭后返回 503，读取中途断连不再派发任务或写响应', async () => {
  const server = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent: new TaskAgent(), port: 0 });
  const reply = () => Object.assign(new EventEmitter(), { writeHead: vi.fn(), end: vi.fn(), destroyed: false });
  const call = vi.spyOn(A2aTaskService.prototype, 'call');
  try {
    await server.listen();
    for (const body of ['{', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks' })]) {
      const response = reply();
      const request = Object.assign(Readable.from([body]), {
        method: 'POST', url: '/a2a', headers: { host: '127.0.0.1', 'a2a-version': '1.0' },
      });
      httpProbe.server.emit('request', request, response);
      assert.ok(response.listenerCount('close') > 0);
      response.destroyed = true;
      response.emit('error', new Error('client left'));
      await setImmediate();
      assert.equal(response.end.mock.calls.length, 0);
    }
    assert.equal(call.mock.calls.length, 0);
    const http = httpProbe.server;
    await server.close();
    const late = reply();
    http.emit('request', Readable.from([]), late);
    assert.equal(late.writeHead.mock.calls[0]?.[0], 503);
  } finally {
    call.mockRestore();
    await server.close();
  }
});

test('A2A 监听入口拒绝非法配置和报文，并限制租户列表与请求体大小', async () => {
  const agent = new TaskAgent();
  for (const invalid of [{ maxTasks: 0 }, { maxBodyBytes: 0 }, { tenantTokens: {} }, { tenantTokens: { ' ': 'bad' } }]) {
    assert.throws(() => new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, ...invalid }));
  }
  assert.throws(() => new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, token: 'single', tenantTokens: { a: 'one' } }), /互斥/u);
  await assert.rejects(new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 65536 }).listen(), /端口非法/);
  const server = new A2aHttpServer({ hostFacade: testHost, defaults: DEFAULTS, agent, port: 0, allowedTenants: ['a'], tenantTokens: { a: 'one', b: 'two' }, maxBodyBytes: 128 });
  assert.throws(() => server.url, /尚未监听/);
  try {
    const url = await server.listen();
    await assert.rejects(server.listen(), /重复启动/);
    assert.equal((await fetch(url)).status, 404);
    const submit = async (body: string, authorization = 'Bearer one') => {
      const res = await fetch(url, { method: 'POST', headers: { 'A2A-Version': '1.0', authorization }, body });
      return await res.json() as { error?: { code: number }; result?: unknown };
    };
    const rpc = { jsonrpc: '2.0', id: 1, method: 'ListTasks' };
    const noToken = await fetch(url, { method: 'POST', headers: { 'A2A-Version': '1.0' }, body: JSON.stringify(rpc) });
    assert.deepEqual((await noToken.json() as { error: { code: number } }).error.code, -32001);
    assert.equal((await submit(JSON.stringify({ ...rpc, method: 'unknown' }))).error?.code, -32601);
    assert.equal((await submit(JSON.stringify({ ...rpc, params: { tenant: 'b' } }))).error?.code, -32001);
    for (const tenant of [' a ', ' ']) assert.ok((await submit(JSON.stringify({ ...rpc, params: { tenant } }))).result);
    assert.equal((await submit('{')).error?.code, -32700);
    assert.equal((await submit(' '.repeat(129))).error?.code, -32600);
    assert.equal((await submit('{}')).error?.code, -32600);
    assert.equal((await submit(JSON.stringify({ ...rpc, params: { tenant: 1 } }))).error?.code, -32602);
    for (const auth of ['Basic one', 'Bearer two']) {
      assert.equal((await submit(JSON.stringify(rpc), auth)).error?.code, -32001);
    }
    assert.ok((await submit(JSON.stringify(rpc))).result);
    const fault = vi.spyOn(A2aTaskService.prototype, 'call').mockRejectedValueOnce(new Error('internal detail'));
    try {
      assert.deepEqual((await submit(JSON.stringify(rpc))).error, { code: -32603, message: 'Internal error' });
    } finally {
      fault.mockRestore();
    }
  } finally {
    await server.close();
  }
});
