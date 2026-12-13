import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestKernel } from '../../src/index.ts';
import type { AgentResult, ModelPort, ModelOutput, ModelRequest, PendingRequest } from '../../src/contracts/public.ts';
import { PassthroughSandbox, AutoApproval } from '../../src/adaptersPublic.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { FileLongTermMemory } from '../../src/kernel/adapters/memory/fileLongTermMemory.ts';
import { MemoryStorage } from '../../src/adaptersPublic.ts';
import type { A2aHttpServer, A2aAgentCard } from '../../src/protocolsPublic.ts';
import { SafePort } from '../../src/kernel/protocolsSupport.ts';

const roots: string[] = []; const kernels: AttestKernel[] = [];
const modelOf = (outputs: readonly ModelOutput[]): ModelPort => {
  let cursor = 0;
  return { name: 'wired-model', generate: async () => outputs[cursor++] ?? { text: 'done' } };
};
const create = async (model: ModelPort, config: Parameters<typeof AttestKernel.create>[0] = {}): Promise<AttestKernel> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-latest-')); roots.push(workspaceRoot);
  const kernel = await AttestKernel.create({ workspaceRoot, model, sandbox: new PassthroughSandbox(), approvals: new AutoApproval(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE, receipts: false, maxSteps: 8, ...config });
  kernels.push(kernel); return kernel;
};
const rpc = async (server: A2aHttpServer, method: string, params: Record<string, unknown> = {}, version: string | null = '1.0'): Promise<Record<string, unknown>> => {
  const response = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(version === null ? {} : { 'A2A-Version': version }) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return await response.json() as Record<string, unknown>;
};
const messageOf = (text: string): Record<string, unknown> => ({ messageId: 'user-1', role: 'ROLE_USER', parts: [{ text }] });
afterEach(async () => { vi.useRealTimers(); for (const kernel of kernels.splice(0)) await kernel.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('官方协议到真实内核的接线', () => {
  it('内核在 A2A 绑定端口期间关闭，不遗留监听', async () => {
    const kernel = await create(modelOf([]));
    const port = await SafePort.acquire('127.0.0.1');
    const opening = kernel.serveA2a({ port });
    const rejected = expect(opening).rejects.toThrow(/关闭/);
    await kernel.close();
    await rejected;
    await expect(fetch(`http://127.0.0.1:${String(port)}/a2a`)).rejects.toThrow();
  });
  it('remember.validAt 真正影响当前召回，未来时点可显式查询', async () => {
    const root = mkdtempSync(join(tmpdir(), 'attestkern-future-')); roots.push(root);
    const memory = new FileLongTermMemory(join(root, 'facts.jsonl'));
    const kernel = await create(modelOf([
      { toolCalls: [{ id: 'future-write', name: 'remember', arguments: { fact: 'project uses future-tool', validAt: '2099-01-01T00:00:00Z' } }] },
      { toolCalls: [{ id: 'current-time', name: 'recall', arguments: { query: 'project' } }] },
      { toolCalls: [{ id: 'future-time', name: 'recall', arguments: { query: 'project', asOf: '2100-01-01T00:00:00Z', knownAt: '2099-02-01T00:00:00Z' } }] },
      { text: 'done' },
    ]), { config: { longTermMemory: memory } });
    const result = await kernel.runTask('记录未来事实并分别查询');
    const outputs = result.events.filter((event) => event.type === 'tool_result').map((event) => event.payload as { callId: string; ok: boolean; output: string });
    expect(JSON.parse(outputs.find((event) => event.callId === 'current-time')!.output)).toMatchObject({ count: 0 });
    expect(outputs.find((event) => event.callId === 'future-time')?.output).toContain('project uses future-tool');
  });
  it('发现卡片 → SendMessage → 真实 memory 写入 → GetTask/ListTasks → 内核关闭释放 HTTP', async () => {
    const kernel = await create(modelOf([
      { toolCalls: [{ id: 'memory-root', name: 'memory', arguments: { command: 'view', path: '/memories' } }] },
      { toolCalls: [{ id: 'memory-write', name: 'memory', arguments: { command: 'create', path: '/memories/wired.md', file_text: 'project uses pnpm' } }] },
      { text: '记忆已写入' },
    ]));
    const server = await kernel.serveA2a(); const url = server.url;
    const card = await (await fetch(new URL('/.well-known/agent-card.json', url))).json() as A2aAgentCard;
    expect(card.supportedInterfaces).toEqual([{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }]);
    const result = await rpc(server, 'SendMessage', { message: messageOf('remember project') });
    const task = (result['result'] as { task: { id: string; status: { state: string } } }).task;
    expect(task.status.state).toBe('TASK_STATE_COMPLETED');
    expect(readFileSync(join(kernel.workspaceRoot, '.attestkern/longterm/memories/wired.md'), 'utf8')).toBe('project uses pnpm');
    const fetched = await rpc(server, 'GetTask', { id: task.id, historyLength: 0 });
    expect((fetched['result'] as { history: unknown[] }).history).toEqual([]);
    expect((await kernel.agent.eventsOf(task.id)).some((event) => event.type === 'tool_result')).toBe(true);
    expect(((await rpc(server, 'ListTasks'))['result'] as { totalSize: number }).totalSize).toBe(1);
    expect((await rpc(server, 'message/send'))['error']).toMatchObject({ code: -32601 });
    expect((await rpc(server, 'SendMessage', {}, null))['error']).toMatchObject({ code: -32009 });
    expect((await rpc(server, 'SubscribeToTask', { id: task.id }))['error']).toMatchObject({ code: -32004 });
    await kernel.close(); await expect(fetch(url)).rejects.toThrow();
  });

  it('异步任务实际运行，取消只停止对应内核会话', async () => {
    const generate = vi.fn(async (request: ModelRequest): Promise<ModelOutput> => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => reject(new Error('model cancelled')), { once: true });
    }));
    const kernel = await create({ name: 'waiting', generate }); const server = await kernel.serveA2a();
    const sent = await rpc(server, 'SendMessage', { message: messageOf('wait'), configuration: { returnImmediately: true } });
    const task = (sent['result'] as { task: { id: string } }).task;
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    expect(((await rpc(server, 'CancelTask', { id: task.id }))['result'] as { status: { state: string } }).status.state).toBe('TASK_STATE_CANCELED');
    await vi.waitFor(() => expect(kernel.agent.runningSessionIds()).toHaveLength(0));
  });

  it('审批挂起经标准任务返回，再以 data.resumeCommands 走真实恢复门禁', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const decide = vi.fn((): Promise<'allow' | 'deny'> => new Promise(() => {}));
      const kernel = await create(modelOf([
        { toolCalls: [{ id: 'pending-memory', name: 'memory', arguments: { command: 'create', path: '/memories/approved.md', file_text: 'project uses npm' } }] },
        { text: 'done' },
      ]), { approvals: { name: 'ask', decide }, config: { approvalSuspend: true } });
      const server = await kernel.serveA2a();
      const sent = await rpc(server, 'SendMessage', { message: messageOf('approval'), configuration: { returnImmediately: true } });
      const id = (sent['result'] as { task: { id: string } }).task.id;
      await vi.waitFor(() => expect(decide).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(300_001);
      vi.useRealTimers();
      // 挂起状态的发布经 turn_interrupted 事件与 A2A 任务状态更新两个异步跳；
      // 高负载下 GetTask 可能先看到 WORKING，等到 INPUT_REQUIRED 再取挂起现场。
      let task: { id: string; status: { state: string }; metadata: { pendingRequests: PendingRequest[] } } | undefined;
      await vi.waitFor(async () => {
        const current = await rpc(server, 'GetTask', { id });
        task = current['result'] as typeof task;
        expect(task?.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      });
      const pending = task!.metadata.pendingRequests[0]!;
      const resumed = await rpc(server, 'SendMessage', { message: { ...messageOf(''), taskId: task!.id, parts: [{ data: { resumeCommands: [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'approve' }] } }] } });
      expect((resumed['result'] as { task: { status: { state: string } } }).task.status.state).toBe('TASK_STATE_COMPLETED');
      expect(readFileSync(join(kernel.workspaceRoot, '.attestkern/longterm/memories/approved.md'), 'utf8')).toBe('project uses npm');
    } finally { vi.useRealTimers(); }
  });

  it('R10 从模型 recall 工具查历史，固化及持久存储重载后答案一致', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-temporal-')); roots.push(workspace);
    const path = join(workspace, 'facts.jsonl'); const memory = new FileLongTermMemory(path);
    const base = { importance: 3, sessionId: 'source', source: 'tool' as const };
    memory.remember({ ...base, id: 'old', text: 'project uses npm', createdAt: '2026-01-01T00:00:00Z', validAt: '2026-01-01T00:00:00Z', recordedAt: '2026-01-01T00:00:00Z' });
    memory.remember({ ...base, id: 'new', text: 'project uses pnpm', createdAt: '2026-04-01T00:00:00Z', validAt: '2026-02-01T00:00:00Z', recordedAt: '2026-04-01T00:00:00Z' });
    memory.consolidate(Date.parse('2026-05-01T00:00:00Z'));
    const restored = new FileLongTermMemory(path);
    const kernel = await create(modelOf([{ toolCalls: [{ id: 'historical-recall', name: 'recall', arguments: { query: 'project', asOf: '2026-03-01T00:00:00Z' } }] }, { text: 'recalled' }]), { config: { longTermMemory: restored } });
    const result = await kernel.runTask('历史查询');
    const event = result.events.find((entry) => entry.type === 'tool_result' && (entry.payload as Record<string, unknown>)['callId'] === 'historical-recall');
    expect(event?.payload).toMatchObject({ ok: true });
    expect(String((event?.payload as Record<string, unknown>)['output'])).toContain('project uses npm');
    expect(String((event?.payload as Record<string, unknown>)['output'])).not.toContain('project uses pnpm');
  });

  it('R9 索引淘汰后仍从存档上下文前缀检索到工具结果', async () => {
    const storage = new MemoryStorage();
    const first = await create(modelOf([{ toolCalls: [{ id: 'indexed-call', name: 'memory', arguments: { command: 'view', path: '/memories' } }] }, { text: 'done' }]), { storage });
    const session = await first.runTask('produce result'); await first.close();
    const second = await create(modelOf([{ toolCalls: [{ id: 'archive-search', name: 'memory_search', arguments: { query: 'tool:memory', session: session.sessionId } }] }, { text: 'found' }]), { storage });
    const result = await second.runTask('search archive');
    const event = result.events.find((entry) => entry.type === 'tool_result' && (entry.payload as Record<string, unknown>)['callId'] === 'archive-search');
    expect(String((event?.payload as Record<string, unknown>)['output'])).toContain('[tool:memory]');
  });

  it('配置 token 后卡片发现仍免鉴权，其余方法 401', async () => {
    const kernel = await create(modelOf([]));
    const server = await kernel.serveA2a({ token: 'host-token' });
    const card = await fetch(new URL('/.well-known/agent-card.json', server.url));
    expect(card.status).toBe(200);
    expect(((await card.json()) as A2aAgentCard).name).toBe('AttestKernel');
    const denied = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks', params: {} }) });
    expect(denied.status).toBe(401);
    const allowed = await fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', Authorization: 'Bearer host-token' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ListTasks', params: {} }) });
    expect(allowed.status).toBe(200);
  });

  it('tenantTokens：租户由匹配令牌推出；A 的令牌不得读写 b 的任务', async () => {
    const kernel = await create(modelOf([{ text: 'done' }]));
    const server = await kernel.serveA2a({ tenantTokens: { a: 'token-a', b: 'token-b' } });
    const rpcAs = async (token: string | null, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'A2A-Version': '1.0' };
      if (token !== null) headers['Authorization'] = `Bearer ${token}`;
      const response = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      return await response.json() as Record<string, unknown>;
    };
    const errorCodeOf = (body: Record<string, unknown>): number | undefined =>
      (body['error'] as { code?: number } | undefined)?.code;
    // 无令牌 / 错误令牌：租户推不出来 ⇒ 不可访问（fail-closed）。
    expect(errorCodeOf(await rpcAs(null, 'ListTasks'))).toBe(-32001);
    expect(errorCodeOf(await rpcAs('token-forged', 'ListTasks'))).toBe(-32001);
    // A 的令牌自述 tenant b（旧实现可读写 b）⇒ 一致性校验拒绝。
    expect(errorCodeOf(await rpcAs('token-a', 'ListTasks', { tenant: 'b' }))).toBe(-32001);
    // 自述一致、或未自述（直接按令牌推出）⇒ 放行。
    expect(errorCodeOf(await rpcAs('token-a', 'ListTasks', { tenant: 'a' }))).toBeUndefined();
    expect(errorCodeOf(await rpcAs('token-b', 'ListTasks'))).toBeUndefined();
    // 任务隔离：a 的任务对 b 不可见、不可取。
    const sent = await rpcAs('token-a', 'SendMessage', { message: messageOf('tenant-a task') });
    const taskId = (sent['result'] as { task: { id: string } }).task.id;
    const bList = await rpcAs('token-b', 'ListTasks');
    expect((bList['result'] as { totalSize: number }).totalSize).toBe(0);
    expect(errorCodeOf(await rpcAs('token-b', 'GetTask', { id: taskId }))).toBe(-32001);
    expect(((await rpcAs('token-a', 'ListTasks'))['result'] as { totalSize: number }).totalSize).toBe(1);
    // 单令牌与租户令牌互斥（配置错误必须显式失败，不静默忽略其一）。
    await expect(kernel.serveA2a({ token: 'host-token', tenantTokens: { a: 'token-a' } })).rejects.toThrow(/互斥/u);
  });

  it('阻塞式 SendMessage 断连后取消内核 run（runningSessionIds 最终为空、任务转 CANCELED）', async () => {
    const generate = vi.fn(async (request: ModelRequest): Promise<ModelOutput> => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => reject(new Error('model cancelled')), { once: true });
    }));
    const kernel = await create({ name: 'waiting', generate });
    const server = await kernel.serveA2a();
    const controller = new AbortController();
    const pending = fetch(server.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: messageOf('wait forever') } }),
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(generate).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(kernel.agent.runningSessionIds()).toHaveLength(0));
    const listed = (await rpc(server, 'ListTasks'))['result'] as { tasks: readonly { status: { state: string } }[] };
    expect(listed.tasks.map((task) => task.status.state)).toEqual(['TASK_STATE_CANCELED']);
  });

  it('恢复失败回滚到挂起现场，resumeError 经 GetTask 可见', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const decide = vi.fn((): Promise<'allow' | 'deny'> => new Promise(() => {}));
      const kernel = await create(modelOf([
        { toolCalls: [{ id: 'pending', name: 'memory', arguments: { command: 'create', path: '/memories/x.md', file_text: 'x' } }] },
        { text: 'done' },
      ]), { approvals: { name: 'ask', decide }, config: { approvalSuspend: true } });
      (kernel.agent as unknown as { resumeSuspended: (sessionId: string, commands: readonly unknown[]) => Promise<never> }).resumeSuspended = async () => { throw new Error('resume exploded'); };
      const server = await kernel.serveA2a();
      const sent = await rpc(server, 'SendMessage', { message: messageOf('approval'), configuration: { returnImmediately: true } });
      const id = (sent['result'] as { task: { id: string } }).task.id;
      await vi.waitFor(() => expect(decide).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(300_001);
      vi.useRealTimers();
      const getBefore = (await rpc(server, 'GetTask', { id }))['result'] as { status: { state: string }; metadata: { resumeError?: string } };
      expect(getBefore.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      const resumed = await rpc(server, 'SendMessage', { message: { ...messageOf(''), taskId: id, parts: [{ data: { resumeCommands: [{ requestId: 'missing', resumeToken: 'missing', action: 'approve' }] } }] } });
      expect((resumed['result'] as { task: { status: { state: string }; metadata: { resumeError: string } } }).task.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect((resumed['result'] as { task: { metadata: { resumeError: string } } }).task.metadata.resumeError).toContain('resume exploded');
      const refetched = (await rpc(server, 'GetTask', { id }))['result'] as { status: { state: string }; metadata: { resumeError?: string } };
      expect(refetched.status.state).toBe('TASK_STATE_INPUT_REQUIRED');
      expect(refetched.metadata?.resumeError).toContain('resume exploded');
    } finally { vi.useRealTimers(); }
  });

  it('终态任务不占容量：写满后新建任务回收最早终态项', async () => {
    const kernel = await create(modelOf([{ text: 'done' }]));
    const server = await kernel.serveA2a({ maxTasks: 2 });
    const first = await rpc(server, 'SendMessage', { message: messageOf('one') });
    const second = await rpc(server, 'SendMessage', { message: messageOf('two') });
    expect(((first['result'] as { task: { status: { state: string } } }).task.status.state)).toBe('TASK_STATE_COMPLETED');
    expect(((second['result'] as { task: { status: { state: string } } }).task.status.state)).toBe('TASK_STATE_COMPLETED');
    const third = await rpc(server, 'SendMessage', { message: messageOf('three') });
    expect((third['error'] as { code: number } | undefined)?.code).toBeUndefined();
    expect(((third['result'] as { task: { status: { state: string } } }).task.status.state)).toBe('TASK_STATE_COMPLETED');
    expect(((await rpc(server, 'ListTasks'))['result'] as { totalSize: number }).totalSize).toBe(2);
  });

  it.each([false, true])('恢复取消后拒绝，终态及容量回收保持有效（回收=$0）', async (reclaim) => {
    const kernel = await create(modelOf([]));
    vi.spyOn(kernel.agent, 'runTask').mockImplementation(async (_prompt, _images, _files, sessionId) => ({ sessionId: sessionId!, steps: 0, events: [], interrupted: true }));
    const deferred: { reject?: (error: Error) => void } = {};
    vi.spyOn(kernel.agent, 'resumeSuspended').mockReturnValue(new Promise<AgentResult>((_resolve, reject) => { deferred.reject = reject; }));
    const server = await kernel.serveA2a({ maxTasks: 1 });
    const sent = await rpc(server, 'SendMessage', { message: messageOf('start') });
    const id = (sent['result'] as { task: { id: string } }).task.id;
    const resumed = await rpc(server, 'SendMessage', { message: { ...messageOf(''), taskId: id, parts: [{ data: { resumeCommands: [{ requestId: 'request', resumeToken: 'token', action: 'approve' }] } }] }, configuration: { returnImmediately: true } });
    expect((resumed['result'] as { task: { status: { state: string } } }).task.status.state).toBe('TASK_STATE_WORKING');
    expect(((await rpc(server, 'CancelTask', { id }))['result'] as { status: { state: string } }).status.state).toBe('TASK_STATE_CANCELED');
    if (reclaim) expect((await rpc(server, 'SendMessage', { message: messageOf('replacement') }))['error']).toBeUndefined();
    deferred.reject!(new Error('resume aborted'));
    const fetched = await rpc(server, 'GetTask', { id });
    if (reclaim) expect(fetched['error']).toMatchObject({ code: -32001 });
    else expect(fetched['result']).toMatchObject({ status: { state: 'TASK_STATE_CANCELED' } });
    expect((await rpc(server, 'ListTasks'))['result']).toMatchObject({ totalSize: 1 });
  });

  it.each([[{ text: ' ' }], [{ data: { resumeCommands: [] } }]])('无效新任务不回收已完成任务：%j', async (parts) => {
    const kernel = await create(modelOf([{ text: 'done' }]));
    const server = await kernel.serveA2a({ maxTasks: 1 });
    const sent = await rpc(server, 'SendMessage', { message: messageOf('valid') });
    const id = (sent['result'] as { task: { id: string } }).task.id;
    expect((await rpc(server, 'SendMessage', { message: { ...messageOf(''), parts: [parts] } }))['error']).toMatchObject({ code: -32005 });
    expect((await rpc(server, 'GetTask', { id }))['result']).toMatchObject({ id, status: { state: 'TASK_STATE_COMPLETED' } });
    expect((await rpc(server, 'ListTasks'))['result']).toMatchObject({ totalSize: 1 });
  });
});
