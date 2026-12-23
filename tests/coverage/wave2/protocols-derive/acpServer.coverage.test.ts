/**
 * 覆盖率补测（wave2 / protocols-derive）：`AcpServer` 协议分发与生命周期接线。
 *
 * 口径：全部走内存传输替身（不 spawn、不出网）；会话运行时由工厂替身注入。
 * 断言聚焦「协议可见结果」——响应/错误码/通知帧，而不是内部字段。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import { AttestError, ErrorCode } from '../../../../src/contracts/errors/attestError.ts';

import type { RpcMessage, RpcRequest, RpcResponse } from '../../../../src/contracts/server/jsonRpc.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AcpSessionOptions, AcpSessionRuntime } from '../../../../src/protocols/acp/agentAcpSession.ts';
import type { AcpRunResult } from '../../../../src/protocols/acp/agentAcpSession.ts';
import type { AcpAuthIdentity, AcpAuthMethod } from '../../../../src/protocols/acp/acpProtocol.ts';
import type { AcpAuthenticator } from '../../../../src/protocols/acp/acpAuthenticator.ts';
import type { AcpTransport } from '../../../../src/protocols/acp/acpStdioTransport.ts';
import { AcpServer } from '../../../../src/protocols/acp/acpServer.ts';
import { ACP_ERROR_INVALID_PARAMS, ACP_ERROR_INVALID_REQUEST, ACP_ERROR_METHOD_NOT_FOUND } from '../../../../src/protocols/acp/acpProtocol.ts';

/** 可等待条件（传输替身是同步推送，响应在微任务后出现）。 */
const waitFor = async (predicate: () => boolean, label = 'condition'): Promise<void> => {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 2));
  }
};

/** 可手动兑现的 Promise。 */
class Deferred<T> {
  public readonly promise: Promise<T>;
  public resolve!: (value: T) => void;
  public reject!: (error: unknown) => void;

  public constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

/** 内存传输替身：记录出站、可注入入站、可触发关闭。 */
class FakeTransport implements AcpTransport {
  public readonly sent: RpcMessage[] = [];
  public closeCalls = 0;
  private handler: ((message: RpcMessage) => void) | undefined;
  private closeHandler: (() => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.handler = callback;
  }

  public onClose = (callback: () => void): void => {
    this.closeHandler = callback;
  };

  public close(): void {
    this.closeCalls += 1;
  }

  public push(message: RpcMessage): void {
    this.handler?.(message);
  }

  public fireClose(): void {
    this.closeHandler?.();
  }

  public responseTo(id: number | string): RpcResponse | undefined {
    return this.sent.find(
      (message): message is RpcResponse =>
        'id' in message && message.id === id && !('method' in message),
    );
  }

  public requestTo(id: number | string): RpcRequest | undefined {
    return this.sent.find(
      (message): message is RpcRequest =>
        'id' in message && message.id === id && 'method' in message,
    );
  }

  public requests(): readonly RpcRequest[] {
    return this.sent.filter((message): message is RpcRequest => 'method' in message);
  }

  public notifications(method: string): readonly RpcMessage[] {
    return this.sent.filter((message) => 'method' in message && message.method === method && !('id' in message));
  }
}

/** 无 onClose 的传输替身（覆盖「自定义传输不提供关闭信号」路径）。 */
class NoCloseTransport implements AcpTransport {
  public readonly sent: RpcMessage[] = [];
  public closeCalls = 0;
  private handler: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.handler = callback;
  }

  public close(): void {
    this.closeCalls += 1;
  }

  public push(message: RpcMessage): void {
    this.handler?.(message);
  }
}

/** 会话运行时替身：可控 run/load 结果与延迟。 */
class FakeRuntime implements AcpSessionRuntime {
  public events: readonly SessionEvent[] = [];
  public runResult: AcpRunResult = { steps: 1, aborted: false, truncated: false };
  public loadError: Error | undefined;
  public runError: Error | undefined;
  public runThrow: unknown = undefined;
  public useDeferredRun = false;
  public useDeferredLoad = false;
  public deferredRun: Deferred<AcpRunResult> | undefined;
  public deferredLoad: Deferred<readonly SessionEvent[]> | undefined;
  public readonly prompts: string[] = [];
  public cancelCalls = 0;
  public disposeCalls = 0;

  public async run(prompt: string): Promise<AcpRunResult> {
    this.prompts.push(prompt);
    if (this.useDeferredRun) {
      this.deferredRun = new Deferred<AcpRunResult>();
      return this.deferredRun.promise;
    }
    if (this.runThrow !== undefined) throw this.runThrow;
    if (this.runError !== undefined) throw this.runError;
    return this.runResult;
  }

  public async load(): Promise<readonly SessionEvent[]> {
    if (this.useDeferredLoad) {
      this.deferredLoad = new Deferred<readonly SessionEvent[]>();
      return this.deferredLoad.promise;
    }
    if (this.loadError !== undefined) throw this.loadError;
    return this.events;
  }

  public cancel(): void {
    this.cancelCalls += 1;
  }

  public dispose(): void {
    this.disposeCalls += 1;
  }
}

/** 会话工厂替身：记录装配参数，按注入的运行时返回。 */
class FakeFactory {
  public readonly options: AcpSessionOptions[] = [];
  public runtime = new FakeRuntime();

  public async create(options: AcpSessionOptions): Promise<AcpSessionRuntime> {
    this.options.push(options);
    return this.runtime;
  }
}

/** 认证端口替身：令牌 `good` 通过。 */
class FakeAuthenticator implements AcpAuthenticator {
  public readonly methods: readonly AcpAuthMethod[] = [{ id: 'token', name: 'Token' }];

  public async authenticate(request: { readonly methodId: string; readonly token?: string | undefined }): Promise<AcpAuthIdentity | undefined> {
    return request.token === 'good' ? { methodId: request.methodId, subject: 'user-1' } : undefined;
  }
}

/** 客户端视图：按 id 发请求并等响应。 */
class FakeClient {
  public nextId = 1;

  public constructor(private readonly transport: FakeTransport) {}

  public async request(method: string, params?: unknown): Promise<RpcResponse> {
    const id = this.nextId;
    this.nextId += 1;
    const message = (
      params === undefined
        ? { jsonrpc: '2.0', id, method }
        : { jsonrpc: '2.0', id, method, params }
    ) as RpcMessage;
    this.transport.push(message);
    await waitFor(() => this.transport.responseTo(id) !== undefined, `response ${method}`);
    return this.transport.responseTo(id) as RpcResponse;
  }

  public notify(method: string, params: unknown): void {
    this.transport.push({ jsonrpc: '2.0', method, params } as RpcMessage);
  }

  public respond(id: number, result: unknown): void {
    this.transport.push({ jsonrpc: '2.0', id, result } as RpcMessage);
  }

  public respondError(id: number, code: number, message: string): void {
    this.transport.push({ jsonrpc: '2.0', id, error: { code, message } } as RpcMessage);
  }
}

/** 组装一次测试会话（服务端已 run）。 */
class Harness {
  public readonly transport = new FakeTransport();
  public readonly factory = new FakeFactory();
  public readonly client: FakeClient;
  public readonly server: AcpServer;
  public readonly running: Promise<void>;

  public constructor(options: { readonly permissionMode?: 'client' | 'auto'; readonly permissionTimeoutMs?: number; readonly requireAuth?: boolean; readonly authenticator?: AcpAuthenticator } = {}) {
    this.client = new FakeClient(this.transport);
    this.server = new AcpServer({
      transport: this.transport,
      sessionFactory: (sessionOptions) => this.factory.create(sessionOptions),
      ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
      ...(options.permissionTimeoutMs !== undefined ? { permissionTimeoutMs: options.permissionTimeoutMs } : {}),
      ...(options.requireAuth !== undefined ? { requireAuth: options.requireAuth } : {}),
      ...(options.authenticator !== undefined ? { authenticator: options.authenticator } : {}),
    }, testHost);
    this.running = this.server.run();
  }

  public async stop(): Promise<void> {
    this.server.close();
    await this.running;
  }
}

/** 会话事件样本。 */
const userEvent = (content: string, id = 'evt-1'): SessionEvent => ({
  id,
  type: 'user',
  sessionId: 'sess',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { content },
});

describe('AcpServer initialize 与认证', () => {
  test('initialize：版本协商、能力声明与注入的 clientCapabilities', async () => {
    const harness = new Harness({ authenticator: new FakeAuthenticator() });
    try {
      const response = await harness.client.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const result = response.result as {
        protocolVersion: number;
        agentCapabilities: { loadSession: boolean; auth?: unknown; sessionCapabilities: unknown };
        authMethods: { id: string }[];
      };
      assert.equal(result.protocolVersion, 1);
      assert.equal(result.agentCapabilities.loadSession, true);
      assert.deepEqual(result.agentCapabilities.auth, { logout: {} });
      assert.deepEqual(result.authMethods.map((method) => method.id), ['token']);
      await harness.client.request('session/new', { cwd: process.cwd() });
      assert.deepEqual(harness.factory.options[0]?.clientCapabilities, { elicitation: { form: {} } });
    } finally {
      await harness.stop();
    }
  });

  test('initialize：protocolVersion 非整数即 -32602', async () => {
    const harness = new Harness();
    try {
      const missing = await harness.client.request('initialize', {});
      assert.equal(missing.error?.code, ACP_ERROR_INVALID_PARAMS);
      const fractional = await harness.client.request('initialize', { protocolVersion: 1.5 });
      assert.equal(fractional.error?.code, ACP_ERROR_INVALID_PARAMS);
    } finally {
      await harness.stop();
    }
  });

  test('requireAuth：未认证的会话类方法一律 -32000；认证后放行并注入身份', async () => {
    const harness = new Harness({ requireAuth: true, authenticator: new FakeAuthenticator() });
    try {
      const denied = await harness.client.request('session/new', { cwd: process.cwd() });
      assert.equal(denied.error?.code, -32000);
      const unknownMethod = await harness.client.request('authenticate', { methodId: 'nope' });
      assert.equal(unknownMethod.error?.code, ACP_ERROR_INVALID_PARAMS);
      const badToken = await harness.client.request('authenticate', { methodId: 'token', token: 'bad' });
      assert.equal(badToken.error?.code, -32000);
      const ok = await harness.client.request('authenticate', { methodId: 'token', token: 'good' });
      assert.deepEqual(ok.result, {});
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      assert.equal(typeof (created.result as { sessionId?: unknown }).sessionId, 'string');
      assert.deepEqual(harness.factory.options[0]?.identity, { methodId: 'token', subject: 'user-1' });
      const logout = await harness.client.request('logout');
      assert.deepEqual(logout.result, {});
    } finally {
      await harness.stop();
    }
  });

  test('无认证端口时 authenticate 一律拒绝、initialize 不声明 auth', async () => {
    const harness = new Harness();
    try {
      const initialized = await harness.client.request('initialize', { protocolVersion: 1 });
      const result = initialized.result as { agentCapabilities: { auth?: unknown }; authMethods: unknown[] };
      assert.equal(result.agentCapabilities.auth, undefined);
      assert.deepEqual(result.authMethods, []);
      const response = await harness.client.request('authenticate', { methodId: 'token' });
      assert.equal(response.error?.code, ACP_ERROR_INVALID_PARAMS);
    } finally {
      await harness.stop();
    }
  });
});

describe('AcpServer 会话生命周期分发', () => {
  test('session/new 校验 cwd；session/list 返回活跃会话', async () => {
    const harness = new Harness();
    try {
      const relative = await harness.client.request('session/new', { cwd: 'relative/path' });
      assert.equal(relative.error?.code, ACP_ERROR_INVALID_PARAMS);
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      assert.ok(sessionId.startsWith('sess'));
      const listed = await harness.client.request('session/list', {});
      const sessions = (listed.result as { sessions: { sessionId: string }[] }).sessions;
      assert.deepEqual(sessions.map((session) => session.sessionId), [sessionId]);
    } finally {
      await harness.stop();
    }
  });

  test('session/list：51 个会话分页 + cursor 续页 + 未知 cursor fail-closed', async () => {
    const harness = new Harness();
    try {
      for (let index = 0; index < 51; index += 1) {
        await harness.client.request('session/new', { cwd: process.cwd() });
      }
      const first = await harness.client.request('session/list', {});
      const page = first.result as { sessions: { sessionId: string }[]; nextCursor?: string };
      assert.equal(page.sessions.length, 50);
      assert.equal(typeof page.nextCursor, 'string');
      const second = await harness.client.request('session/list', { cursor: page.nextCursor });
      assert.equal((second.result as { sessions: unknown[] }).sessions.length, 1);
      const unknown = await harness.client.request('session/list', { cursor: 'nope' });
      assert.equal(unknown.error?.code, ACP_ERROR_INVALID_PARAMS);
    } finally {
      await harness.stop();
    }
  });

  test('session/load：回放历史并发 session/update；cwd 不匹配 fail-closed', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      harness.factory.runtime.events = [userEvent('历史消息')];
      const mismatch = await harness.client.request('session/load', { sessionId, cwd: `${process.cwd()}-other` });
      assert.equal(mismatch.error?.code, ACP_ERROR_INVALID_PARAMS);
      const loaded = await harness.client.request('session/load', { sessionId, cwd: process.cwd() });
      assert.deepEqual(loaded.result, {});
      await waitFor(
        () => harness.transport.notifications('session/update').length >= 1,
        'session/load 回放通知',
      );
      const updates = harness.transport.notifications('session/update');
      const payloads = updates.map((message) => (message as unknown as { params: { update: { sessionUpdate: string } } }).params.update.sessionUpdate);
      assert.ok(payloads.includes('user_message_chunk'));
    } finally {
      await harness.stop();
    }
  });

  test('session/load：新建运行时加载失败时关闭会话并上抛；close 后同 id 可重新 load', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const closed = await harness.client.request('session/close', { sessionId });
      assert.deepEqual(closed.result, {});
      assert.equal(harness.factory.runtime.cancelCalls, 1);
      assert.equal(harness.factory.runtime.disposeCalls, 1);
      harness.factory.runtime.events = [];
      const reloaded = await harness.client.request('session/load', { sessionId, cwd: process.cwd() });
      assert.deepEqual(reloaded.result, {});
      harness.factory.runtime.loadError = new Error('存储损坏');
      const createdAgain = await harness.client.request('session/new', { cwd: process.cwd() });
      const another = (createdAgain.result as { sessionId: string }).sessionId;
      const failed = await harness.client.request('session/load', { sessionId: another, cwd: process.cwd() });
      assert.equal(failed.error?.code, -32603);
      assert.match(String(failed.error?.message), /存储损坏/u);
    } finally {
      await harness.stop();
    }
  });

  test('session/resume：活跃会话直接复用；关闭/未知/空历史分别 fail-closed', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const active = await harness.client.request('session/resume', { sessionId, cwd: process.cwd() });
      assert.deepEqual(active.result, {});
      const mismatch = await harness.client.request('session/resume', { sessionId, cwd: `${process.cwd()}-other` });
      assert.equal(mismatch.error?.code, ACP_ERROR_INVALID_PARAMS);
      const closed = await harness.client.request('session/close', { sessionId });
      assert.deepEqual(closed.result, {});
      const afterClose = await harness.client.request('session/resume', { sessionId, cwd: process.cwd() });
      assert.equal(afterClose.error?.code, ACP_ERROR_INVALID_PARAMS);
      assert.match(String(afterClose.error?.message), /已关闭/u);
      const empty = await harness.client.request('session/resume', { sessionId: 'sess-never', cwd: process.cwd() });
      assert.equal(empty.error?.code, ACP_ERROR_INVALID_PARAMS);
      assert.match(String(empty.error?.message), /未知会话/u);
    } finally {
      await harness.stop();
    }
  });

  test('session/close：未知会话 -32602；重复 close 幂等', async () => {
    const harness = new Harness();
    try {
      const unknown = await harness.client.request('session/close', { sessionId: 'sess-missing' });
      assert.equal(unknown.error?.code, ACP_ERROR_INVALID_PARAMS);
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      assert.deepEqual((await harness.client.request('session/close', { sessionId })).result, {});
      assert.deepEqual((await harness.client.request('session/close', { sessionId })).result, {});
    } finally {
      await harness.stop();
    }
  });
});

describe('AcpServer prompt 与取消', () => {
  test('session/prompt：正常结束 / 截断 / 标题 / 参数校验', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const missing = await harness.client.request('session/prompt', { sessionId });
      assert.equal(missing.error?.code, ACP_ERROR_INVALID_PARAMS);
      const unknown = await harness.client.request('session/prompt', { sessionId: 'sess-missing', prompt: [{ type: 'text', text: 'x' }] });
      assert.equal(unknown.error?.code, ACP_ERROR_INVALID_PARAMS);
      const end = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '第一行\n第二行' }],
      });
      assert.deepEqual(end.result, { stopReason: 'end_turn' });
      assert.equal(harness.factory.runtime.prompts[0], '第一行\n第二行');
      harness.factory.runtime.runResult = { steps: 1, aborted: false, truncated: false, verificationState: 'failed' };
      const failed = await harness.client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '核验' }] });
      assert.deepEqual(failed.result, { stopReason: 'end_turn', _meta: { 'attestkern/verificationState': 'failed' } });
      harness.factory.runtime.runResult = { steps: 3, aborted: false, truncated: true };
      const truncated = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '第二轮' }],
      });
      assert.deepEqual(truncated.result, { stopReason: 'max_turn_requests' });
      const listed = await harness.client.request('session/list', {});
      assert.equal((listed.result as { sessions: { title?: string }[] }).sessions[0]?.title, '第一行');
    } finally {
      await harness.stop();
    }
  });

  test('session/prompt：运行异常转 -32603；busy 会话拒绝并发回合', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      harness.factory.runtime.useDeferredRun = true;
      const pending = harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '慢回合' }],
      });
      await waitFor(() => harness.factory.runtime.deferredRun !== undefined, '首个回合已启动');
      const busy = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '并发回合' }],
      });
      assert.equal(busy.error?.code, ACP_ERROR_INVALID_REQUEST);
      harness.factory.runtime.deferredRun?.resolve({ steps: 1, aborted: false, truncated: false });
      assert.deepEqual((await pending).result, { stopReason: 'end_turn' });
      harness.factory.runtime.useDeferredRun = false;
      harness.factory.runtime.runError = new Error('模型炸了');
      const failed = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '失败回合' }],
      });
      assert.equal(failed.error?.code, -32603);
      assert.match(String(failed.error?.message), /模型炸了/u);
      assert.equal(failed.error?.data, undefined);
      for (const reason of [ErrorCode.TURN_NOT_SAVED, ErrorCode.TURN_SUSPENDED]) {
        harness.factory.runtime.runError = new AttestError(reason, '等待恢复');
        const blocked = await harness.client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] });
        assert.deepEqual(blocked.error, { code: -32603, message: '等待恢复', data: { reason } });
      }
    } finally {
      await harness.stop();
    }
  });

  test('session/cancel：标记取消、中止运行时并在取消后把异常回合读成 cancelled', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      harness.factory.runtime.useDeferredRun = true;
      const pending = harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: '要取消' }],
      });
      await waitFor(() => harness.factory.runtime.deferredRun !== undefined, '回合已启动');
      harness.client.notify('session/cancel', { sessionId });
      await waitFor(() => harness.factory.runtime.cancelCalls === 1, '运行时已取消');
      harness.factory.runtime.deferredRun?.reject(new Error('aborted by user'));
      const response = await pending;
      assert.deepEqual(response.result, { stopReason: 'cancelled' });
      harness.client.notify('session/cancel', { sessionId: 'sess-missing' });
    } finally {
      await harness.stop();
    }
  });

  test('未知方法与未知通知：请求回 -32601，通知静默', async () => {
    const harness = new Harness();
    try {
      const response = await harness.client.request('bogus/method', {});
      assert.equal(response.error?.code, ACP_ERROR_METHOD_NOT_FOUND);
      harness.client.notify('bogus/notification', {});
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      assert.equal(harness.transport.responseTo(harness.client.nextId), undefined);
    } finally {
      await harness.stop();
    }
  });
});

describe('AcpServer 权限与提问上行', () => {
  test('审批端口：读类放行 / auto 放行 / 写类发权限请求并兑现 always 记忆', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const approvals = harness.factory.options[0]?.approvals;
      assert.ok(approvals !== undefined);
      assert.equal(approvals.name, 'acp');
      // 未声明的第三方端口会被组合守卫保守拒绝。client 必须显式声明，并实际向客户端请求写权限。
      assert.equal(approvals.permitsEverything, false);
      assert.equal(await approvals.decide({ sessionId, toolName: 'read_file', target: 'a' }), 'allow');
      const first = approvals.decide({ sessionId, toolName: 'write_file', target: 'b' });
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      const permission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(permission !== undefined && typeof permission.id === 'number');
      harness.client.respond(permission.id as number, {
        outcome: { outcome: 'selected', optionId: 'allow-always' },
      });
      assert.equal(await first, 'allow');
      // 总是允许按「工具 + 入参摘要」记忆：同工具、无入参（摘要相同）免二次询问。
      assert.equal(await approvals.decide({ sessionId, toolName: 'write_file', target: 'b' }), 'allow');
      const auto = new Harness({ permissionMode: 'auto' });
      try {
        const autoCreated = await auto.client.request('session/new', { cwd: process.cwd() });
        const autoId = (autoCreated.result as { sessionId: string }).sessionId;
        // 2026-12-12 CR4：auto 档必须自述「放权」，否则「放权审批 × 非隔离沙箱」守卫看不到。
        assert.equal(auto.factory.options[0]?.approvals.permitsEverything, true);
        assert.equal(
          await auto.factory.options[0]?.approvals.decide({ sessionId: autoId, toolName: 'write_file', target: 'x' }),
          'allow',
        );
        assert.equal(auto.transport.requests().some((request) => request.method === 'session/request_permission'), false);
      } finally {
        await auto.stop();
      }
    } finally {
      await harness.stop();
    }
  });

  test('权限弹窗携带入参；同工具同目标但载荷不同必须重新询问', async () => {
    // 2026-12-12 CR5/p26-2：旧实现丢弃 args，且 always 记忆键取展示用 target ⇒
    // 前 120 字符相同、尾巴不同的另一次调用会命中已批准项（未经审阅的载荷被永久放行）。
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const approvals = harness.factory.options[0]?.approvals;
      assert.ok(approvals !== undefined);
      const first = approvals.decide({
        sessionId,
        toolName: 'write_file',
        target: 'notes.md',
        args: { path: 'notes.md', content: 'A' },
      });
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      const firstPermission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(firstPermission !== undefined && typeof firstPermission.id === 'number');
      const firstParams = firstPermission.params as { toolCall: { rawInput?: unknown } };
      assert.deepEqual(firstParams.toolCall.rawInput, { path: 'notes.md', content: 'A' }, '弹窗必须让用户看到将执行的入参');
      harness.client.respond(firstPermission.id as number, {
        outcome: { outcome: 'selected', optionId: 'allow-always' },
      });
      assert.equal(await first, 'allow');
      const asked = harness.transport.requests().filter((request) => request.method === 'session/request_permission').length;
      const second = approvals.decide({
        sessionId,
        toolName: 'write_file',
        target: 'notes.md',
        args: { path: 'notes.md', content: 'B' },
      });
      await waitFor(
        () => harness.transport.requests().filter((request) => request.method === 'session/request_permission').length > asked,
        '载荷不同必须重新询问',
      );
      const secondPermission = harness.transport.requests()
        .filter((request) => request.method === 'session/request_permission').at(-1);
      assert.ok(secondPermission !== undefined && typeof secondPermission.id === 'number');
      harness.client.respond(secondPermission.id as number, {
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      assert.equal(await second, 'allow');
    } finally {
      await harness.stop();
    }
  });

  test('权限弹窗入参超过 8 KiB：降级为截断预览（仍是合法 JSON 文本）', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const approvals = harness.factory.options[0]?.approvals;
      assert.ok(approvals !== undefined);
      const decided = approvals.decide({
        sessionId,
        toolName: 'write_file',
        target: 'big.txt',
        args: { path: 'big.txt', content: 'x'.repeat(9_000) },
      });
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      const permission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(permission !== undefined && typeof permission.id === 'number');
      const params = permission.params as {
        toolCall: { rawInput?: { truncated?: boolean; bytes?: number; preview?: string } };
      };
      assert.equal(params.toolCall.rawInput?.truncated, true);
      assert.ok((params.toolCall.rawInput?.bytes ?? 0) > 8 * 1024);
      assert.ok(Buffer.byteLength(String(params.toolCall.rawInput?.preview), 'utf8') <= 8 * 1024);
      harness.client.respond(permission.id as number, {
        outcome: { outcome: 'selected', optionId: 'allow-once' },
      });
      assert.equal(await decided, 'allow');
    } finally {
      await harness.stop();
    }
  });

  test('target 退化为工具名的工具（rollback/run_plan）不提供 allow-always', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const approvals = harness.factory.options[0]?.approvals;
      assert.ok(approvals !== undefined);
      const decided = approvals.decide({
        sessionId,
        toolName: 'rollback',
        target: 'rollback',
        args: { checkpoint: 'cp-1' },
      });
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      const permission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(permission !== undefined && typeof permission.id === 'number');
      const params = permission.params as { options?: readonly { optionId: string }[] };
      assert.deepEqual(
        (params.options ?? []).map((option) => option.optionId),
        ['allow-once', 'reject-once', 'reject-always'],
        '盲点工具不得提供「总是允许」',
      );
      // 伪造未提供的 allow-always ⇒ 不在提供集合 ⇒ deny（且不写会话记忆）。
      harness.client.respond(permission.id as number, {
        outcome: { outcome: 'selected', optionId: 'allow-always' },
      });
      assert.equal(await decided, 'deny');
    } finally {
      await harness.stop();
    }
  });

  test('prompt 含无 text 的 resource（blob）→ -32602；带 text 的 resource 正常并入', async () => {
    // 2026-12-12 CR5/p26-5：声明 embeddedContext 却静默丢弃 blob/uri 资源，客户端以为已送达。
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const rejected = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'resource', resource: { uri: 'file:///x.bin', mimeType: 'application/octet-stream', blob: 'AAECAw==' } }],
      });
      assert.equal(rejected.error?.code, ACP_ERROR_INVALID_PARAMS);
      const accepted = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'resource', resource: { uri: 'file:///x.md', text: '内嵌文本' } }],
      });
      assert.equal(accepted.error, undefined);
      assert.deepEqual(harness.factory.runtime.prompts, ['内嵌文本']);
    } finally {
      await harness.stop();
    }
  });

  test('权限回包：错误/取消/伪造 optionId 一律 deny；reject-always 记入会话', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const approvals = harness.factory.options[0]?.approvals;
      assert.ok(approvals !== undefined);
      const decideAndRespond = async (result: unknown): Promise<string> => {
        const decided = approvals.decide({ sessionId, toolName: 'write_file', target: 'p' });
        await waitFor(() => harness.transport.requests().filter((request) => request.method === 'session/request_permission').length > 0, '权限请求');
        const permission = harness.transport.requests().filter((request) => request.method === 'session/request_permission').at(-1);
        assert.ok(permission !== undefined && typeof permission.id === 'number');
        harness.client.respond(permission.id as number, result);
        return decided;
      };
      assert.equal(await decideAndRespond({ outcome: { outcome: 'cancelled' } }), 'deny');
      assert.equal(await decideAndRespond({ outcome: { outcome: 'selected', optionId: 'allowEverything' } }), 'deny');
      assert.equal(await decideAndRespond({}), 'deny');
      assert.equal(await decideAndRespond({ outcome: { outcome: 'selected', optionId: 'reject-always' } }), 'deny');
      assert.equal(await approvals.decide({ sessionId, toolName: 'write_file', target: 'p' }), 'deny');
    } finally {
      await harness.stop();
    }
  });

  test('权限等待：超时按 cancelled 兑现；取消通知收尾在途权限', async () => {
    const timeout = new Harness({ permissionTimeoutMs: 5 });
    try {
      const created = await timeout.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      assert.equal(
        await timeout.factory.options[0]?.approvals.decide({ sessionId, toolName: 'write_file', target: 't' }),
        'deny',
      );
    } finally {
      await timeout.stop();
    }
    const cancel = new Harness({ permissionTimeoutMs: 0 });
    try {
      const created = await cancel.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const decided = cancel.factory.options[0]?.approvals.decide({ sessionId, toolName: 'write_file', target: 'c' });
      await waitFor(() => cancel.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      cancel.client.notify('session/cancel', { sessionId });
      assert.equal(await decided, 'deny');
    } finally {
      await cancel.stop();
    }
  });

  test('提问上行：单选走 request_permission，多选走 elicitation', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      await harness.client.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const responder = harness.factory.options[0]?.userResponder;
      assert.ok(responder !== undefined);
      assert.equal(responder.name, 'acp-question');
      const single = responder.ask(
        [{ id: 'q1', question: '选一个', options: [{ label: 'A' }, { label: 'B' }] }],
        { sessionId },
      );
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '单选权限请求');
      const permission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(permission !== undefined && typeof permission.id === 'number');
      harness.client.respond(permission.id as number, { outcome: { outcome: 'selected', optionId: 'B' } });
      assert.deepEqual(await single, [{ id: 'q1', selected: ['B'] }]);
      const multi = responder.ask(
        [{ id: 'q2', question: '多选', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] }],
        { sessionId },
      );
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'elicitation/create'), '多选 elicitation');
      const elicitation = harness.transport.requests().find((request) => request.method === 'elicitation/create');
      assert.ok(elicitation !== undefined && typeof elicitation.id === 'number');
      harness.client.respond(elicitation.id as number, { action: 'accept', content: { answer: ['Y', 'bad'] } });
      assert.deepEqual(await multi, [{ id: 'q2', selected: ['Y'] }]);
    } finally {
      await harness.stop();
    }
  });

  test('客户端响应路由：错误回包按 cancelled 兑现；未知/非数字 id 忽略', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const decided = harness.factory.options[0]?.approvals.decide({ sessionId, toolName: 'write_file', target: 'e' });
      await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
      const permission = harness.transport.requests().find((request) => request.method === 'session/request_permission');
      assert.ok(permission !== undefined && typeof permission.id === 'number');
      harness.client.respondError(permission.id as number, -32603, 'client failed');
      assert.equal(await decided, 'deny');
      harness.transport.push({ jsonrpc: '2.0', id: 'string-id', result: {} } as RpcMessage);
      harness.transport.push({ jsonrpc: '2.0', result: {} } as RpcMessage);
      harness.transport.push({ jsonrpc: '2.0', id: 999, result: {} } as RpcMessage);
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      const listed = await harness.client.request('session/list', {});
      assert.equal(listed.error, undefined);
      assert.deepEqual(
        (listed.result as { sessions: { sessionId: string }[] }).sessions.map((session) => session.sessionId),
        [sessionId],
      );
    } finally {
      await harness.stop();
    }
  });
});

describe('AcpServer 边界与提问超时', () => {
  class ThrowingAuthenticator implements AcpAuthenticator {
    public readonly methods: readonly AcpAuthMethod[] = [{ id: 'token', name: 'Token' }];

    public async authenticate(): Promise<AcpAuthIdentity | undefined> {
      throw '认证端口炸了';
    }
  }

  test('非 Error 抛出仍转 -32603 文案；cancel 参数缺失时静默', async () => {
    const harness = new Harness({ authenticator: new ThrowingAuthenticator() });
    try {
      const authFailed = await harness.client.request('authenticate', { methodId: 'token' });
      assert.equal(authFailed.error?.code, -32603);
      assert.match(String(authFailed.error?.message), /认证端口炸了/u);
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      harness.factory.runtime.runThrow = '模型字符串错误';
      const promptFailed = await harness.client.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'x' }],
      });
      assert.equal(promptFailed.error?.code, -32603);
      assert.match(String(promptFailed.error?.message), /模型字符串错误/u);
      harness.client.notify('session/cancel', {});
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    } finally {
      await harness.stop();
    }
  });

  test('提问超时：单选 pending 与 elicitation 都按取消兑现', async () => {
    const harness = new Harness({ permissionTimeoutMs: 5 });
    try {
      await harness.client.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const responder = harness.factory.options[0]?.userResponder;
      assert.ok(responder !== undefined);
      assert.deepEqual(
        await responder.ask([{ id: 'q1', question: '单选', options: [{ label: 'A' }] }], { sessionId }),
        [{ id: 'q1', selected: [] }],
      );
      assert.deepEqual(
        await responder.ask(
          [{ id: 'q2', question: '多选', multiSelect: true, options: [{ label: 'A' }] }],
          { sessionId },
        ),
        [{ id: 'q2', selected: [] }],
      );
    } finally {
      await harness.stop();
    }
  });

  test('提问回包：elicitation 错误 / 非法动作 / decline 都收敛为空回答', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    try {
      await harness.client.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { elicitation: { form: {} } },
      });
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      const responder = harness.factory.options[0]?.userResponder;
      assert.ok(responder !== undefined);
      const multi = [{ id: 'q', question: '多选', multiSelect: true, options: [{ label: 'A' }] }] as const;
      const errorCase = responder.ask(multi, { sessionId });
      await waitFor(() => harness.transport.requests().filter((request) => request.method === 'elicitation/create').length === 1, 'elicitation 1');
      const first = harness.transport.requests().filter((request) => request.method === 'elicitation/create')[0];
      assert.ok(first !== undefined && typeof first.id === 'number');
      harness.client.respondError(first.id as number, -32603, 'client failed');
      assert.deepEqual(await errorCase, [{ id: 'q', selected: [] }]);
      const weird = responder.ask(multi, { sessionId });
      await waitFor(() => harness.transport.requests().filter((request) => request.method === 'elicitation/create').length === 2, 'elicitation 2');
      const second = harness.transport.requests().filter((request) => request.method === 'elicitation/create')[1];
      assert.ok(second !== undefined && typeof second.id === 'number');
      harness.client.respond(second.id as number, { action: 'weird' });
      assert.deepEqual(await weird, [{ id: 'q', selected: [] }]);
      const declined = responder.ask([{ id: 'open', question: '开放题' }], { sessionId });
      await waitFor(() => harness.transport.requests().filter((request) => request.method === 'elicitation/create').length === 3, 'elicitation 3');
      const third = harness.transport.requests().filter((request) => request.method === 'elicitation/create')[2];
      assert.ok(third !== undefined && typeof third.id === 'number');
      harness.client.respond(third.id as number, { action: 'decline' });
      assert.deepEqual(await declined, [{ id: 'open', selected: [] }]);
    } finally {
      await harness.stop();
    }
  });

  test('关闭后入站请求不再产生响应帧', async () => {
    const harness = new Harness();
    harness.server.close();
    await harness.running;
    const before = harness.transport.sent.length;
    harness.transport.push({ jsonrpc: '2.0', id: 77, method: 'initialize', params: { protocolVersion: 1 } } as RpcMessage);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.equal(harness.transport.sent.length, before);
  });
});

describe('AcpServer run/close 生命周期', () => {
  test('close：关闭传输、收尾挂起权限并让 run 返回；关闭后不再发帧', async () => {
    const harness = new Harness({ permissionTimeoutMs: 0 });
    const created = await harness.client.request('session/new', { cwd: process.cwd() });
    const sessionId = (created.result as { sessionId: string }).sessionId;
    const decided = harness.factory.options[0]?.approvals.decide({ sessionId, toolName: 'write_file', target: 'z' });
    await waitFor(() => harness.transport.requests().some((request) => request.method === 'session/request_permission'), '权限请求');
    harness.server.close();
    await harness.running;
    assert.equal(harness.transport.closeCalls, 1);
    assert.equal(await decided, 'deny');
    const before = harness.transport.sent.length;
    harness.factory.options[0]?.events.emit(userEvent('关闭后'));
    assert.equal(harness.transport.sent.length, before);
    const reopen = harness.server.run();
    await reopen;
  });

  test('run：传输关闭回调兑现 run；重复 run 复用同一 Promise；close 后 run 立即返回', async () => {
    const harness = new Harness();
    try {
      const running = harness.server.run();
      harness.transport.fireClose();
      await running;
      const again = harness.server.run();
      await again;
    } finally {
      await harness.stop();
    }
  });

  test('run：传输无 onClose 时不悬挂——close() 兑现收尾', async () => {
    const transport = new NoCloseTransport();
    const factory = new FakeFactory();
    const server = new AcpServer({
      transport,
      sessionFactory: (options) => factory.create(options),
    }, testHost);
    const running = server.run();
    server.close();
    await running;
  });

  test('事件出口：会话存在时映射为 session/update，会话关闭后静默丢弃', async () => {
    const harness = new Harness();
    try {
      const created = await harness.client.request('session/new', { cwd: process.cwd() });
      const sessionId = (created.result as { sessionId: string }).sessionId;
      harness.factory.options[0]?.events.emit(userEvent('实时'));
      harness.factory.options[0]?.events.emit({
        ...userEvent('实时 2'),
        id: 'evt-2',
        type: 'assistant',
        payload: { content: '答复' },
      });
      await waitFor(() => harness.transport.notifications('session/update').length >= 1, '实时 session/update');
      await harness.client.request('session/close', { sessionId });
      const before = harness.transport.sent.length;
      harness.factory.options[0]?.events.emit(userEvent('关闭后'));
      assert.equal(harness.transport.sent.length, before);
    } finally {
      await harness.stop();
    }
  });
});
