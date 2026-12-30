/**
 * Wave2 / plugin worker：`PluginWorkerSupervisor` 的父进程侧生命周期。
 *
 * 判据口径：`node:child_process.spawn` 换成假子进程（PassThrough 流 + EventEmitter），
 * `ProcessTreeKiller` 换成记录桩——**不 spawn 真实 Node/插件进程、不发真实信号**。
 * 协议消息通过假 stdout 注入，等价于真实 worker 的行协议。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';

const core = vi.hoisted(() => ({
  spawn: vi.fn(),
  children: [] as unknown[],
}));

const killer = vi.hoisted(() => ({
  kill: vi.fn(),
  killPid: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: unknown[]): unknown => core.spawn(...args),
  };
});

vi.mock('../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts', () => ({
  processTreeKiller: killer,
}));

const { PluginWorkerSupervisor } = await import(
  '../../../../src/kernel/plugin/worker/pluginWorkerSupervisor.ts'
);
const { PluginWorkerCounters } = await import(
  '../../../../src/kernel/plugin/worker/pluginWorkerCounters.ts'
);
const { PluginWorkerLimits } = await import(
  '../../../../src/kernel/plugin/worker/pluginWorkerLimits.ts'
);

interface ProtocolMessage {
  readonly v: number;
  readonly session: string;
  readonly kind: string;
  readonly id?: number;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly ok?: boolean;
  readonly nonce?: string;
  readonly plugin?: unknown;
}

class FakeChild extends EventEmitter {
  public pid: number | undefined = 4242;
  public exitCode: number | null = null;
  public failWrite = false;
  public readonly sent: ProtocolMessage[] = [];
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public readonly kill = vi.fn();
  public readonly unref = vi.fn();
  public readonly stdin = {
    write: (chunk: string): boolean => {
      if (this.failWrite) {
        this.failWrite = false;
        throw new Error('write boom');
      }
      this.sent.push(JSON.parse(chunk) as ProtocolMessage);
      return true;
    },
  };

  /** 发送一条协议消息（等价于 worker 写一行 JSON）。 */
  public send(message: unknown): void {
    this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  /** 发送原始文本（用于非法帧/空行/超长帧）。 */
  public sendRaw(text: string): void {
    this.stdout.write(text);
  }

  /** 触发退出事件。 */
  public exit(code: number | null, signal: string | null = null): void {
    this.exitCode = code;
    this.emit('exit', code, signal);
  }
}

const children: FakeChild[] = [];

beforeEach(() => {
  killer.kill.mockClear();
  killer.killPid.mockClear();
  children.splice(0);
  core.children.splice(0);
  core.spawn.mockReset();
  core.spawn.mockImplementation(() => {
    const child = new FakeChild();
    children.push(child);
    return child;
  });
});

afterEach(() => {
  for (const child of children) {
    child.stdout.destroy();
    child.stderr.destroy();
  }
  vi.clearAllTimers();
});

const supervisorOf = (
  overrides: Record<string, unknown> = {},
  metrics = new PluginWorkerCounters(),
): InstanceType<typeof PluginWorkerSupervisor> =>
  new PluginWorkerSupervisor({
    pluginName: 'demo-plugin',
    entryPath: 'C:/tmp/plugin/index.js',
    ...overrides,
  }, metrics);

const childOf = (): FakeChild => {
  const child = children[0];
  assert.ok(child !== undefined, 'spawn 未被调用');
  return child;
};

/** 等待假 stdout 上出现一条满足条件的消息（推进读游标）。 */
const nextOf = async (
  child: FakeChild,
  predicate: (message: ProtocolMessage) => boolean,
  cursor: { value: number },
): Promise<ProtocolMessage> => {
  let found: ProtocolMessage | undefined;
  await vi.waitFor(
    () => {
      for (let index = cursor.value; index < child.sent.length; index += 1) {
        const message = child.sent[index];
        if (message !== undefined && predicate(message)) {
          found = message;
          cursor.value = index + 1;
          return;
        }
      }
      throw new Error('消息尚未到达');
    },
    { timeout: 3_000, interval: 5 },
  );
  assert.ok(found !== undefined);
  return found;
};

const handshake = async (cursor: { value: number }, child = childOf()): Promise<void> => {
  const hello = await nextOf(child, (message) => message.kind === 'hello', cursor);
  child.send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce, pid: 7777 },
  });
};

const activate = async (cursor: { value: number }, child = childOf()): Promise<ProtocolMessage> => {
  const request = await nextOf(
    child,
    (message) => message.kind === 'req' && message.method === 'plugin.activate',
    cursor,
  );
  child.send({ v: 1, session: request.session, kind: 'res', id: request.id, ok: true, result: {} });
  return request;
};

const startReady = async (
  supervisor: InstanceType<typeof PluginWorkerSupervisor>,
  onTool: (registration: unknown) => void = () => undefined,
): Promise<{ readonly hello: ProtocolMessage; readonly cursor: { value: number } }> => {
  const cursor = { value: 0 };
  const starting = supervisor.start(onTool);
  const child = children.at(-1);
  assert.ok(child);
  await handshake(cursor, child);
  await activate(cursor, child);
  await starting;
  assert.equal(supervisor.state, 'ready');
  const hello = await nextOf(child, (message) => message.kind === 'hello', { value: 0 });
  return { hello, cursor };
};

test('Worker 重启沿用创建时的权限，不能被另一个宿主关闭', async () => {
  const restricted = KernelEnv.withSnapshot({}, () => supervisorOf());
  const other = { [ENV.pluginWorkerPermission]: '0' };
  const relaxed = KernelEnv.withSnapshot(other, () => supervisorOf());
  await KernelEnv.withSnapshot(other, () => startReady(restricted));
  childOf().exit(1);
  await restricted.stop();
  await KernelEnv.withSnapshot(other, () => startReady(restricted));
  await KernelEnv.withSnapshot({}, () => startReady(relaxed));
  const permissions = core.spawn.mock.calls.map(([, args]) => Array.isArray(args) && args.includes('--permission'));
  assert.deepEqual(permissions, [true, true, false]);
  children[1]?.exit(0);
  children[2]?.exit(0);
  await Promise.all([restricted.stop(), relaxed.stop()]);
});

test('同名插件并行启动时各自计数，重启累加，显式共享的汇总只记录一次', async () => {
  const total = new PluginWorkerCounters();
  const first = new PluginWorkerCounters(total);
  const second = new PluginWorkerCounters(total);
  const a = supervisorOf({}, first);
  const b = supervisorOf({}, second);
  await Promise.all([startReady(a), startReady(b)]);
  const name = 'demo-plugin';
  assert.equal(first.snapshot(name).activations, 1);
  assert.equal(second.snapshot(name).activations, 1);
  assert.equal(total.snapshot(name).activations, 2);
  childOf().exit(1);
  await a.stop();
  await startReady(a);
  assert.deepEqual(first.snapshot(name), { activations: 2, calls: 0, failures: 0, crashes: 1 });
  assert.deepEqual(second.snapshot(name), { activations: 1, calls: 0, failures: 0, crashes: 0 });
  assert.deepEqual(total.snapshot(name), { activations: 3, calls: 0, failures: 0, crashes: 1 });
  children[1]?.exit(0);
  children[2]?.exit(0);
  await Promise.all([a.stop(), b.stop()]);
});

const contextOf = (): ToolContext => ({ sessionId: 's-1', workspaceRoot: 'C:/ws' });

const callOf = (): ToolCall =>
  ({ id: 'call-1', name: 'remote_tool', arguments: { q: 1 } }) as unknown as ToolCall;

const skipStart = (starting: Promise<void>): void => {
  starting.catch(() => undefined);
};

test('start：spawn 默认 worker 入口 + 握手 ready + activate ⇒ ready，pid 取 worker 自报', async () => {
  const supervisor = supervisorOf({ pluginVersion: '1.2.3' });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  assert.deepEqual(hello.plugin, { name: 'demo-plugin', version: '1.2.3' });
  assert.equal(hello.v, 1);
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce, pid: 7777 },
  });
  const request = await nextOf(
    childOf(),
    (message) => message.kind === 'req' && message.method === 'plugin.activate',
    cursor,
  );
  assert.deepEqual(request.params, {});
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: { activated: true },
  });
  await starting;
  assert.equal(supervisor.state, 'ready');
  assert.equal(supervisor.pid, 7777);
  assert.equal(supervisor.snapshot().activations, 1);

  const spawnArgs = core.spawn.mock.calls[0] as unknown as [
    string,
    readonly string[],
    Record<string, unknown>,
  ];
  assert.equal(spawnArgs[0], process.execPath);
  assert.ok(spawnArgs[1].includes('--plugin-worker'));
  assert.ok(String(spawnArgs[1][spawnArgs[1].length - 2]).endsWith('pluginWorkerMain.mjs'));
  assert.equal(spawnArgs[2]['cwd'], 'C:/tmp/plugin');
  assert.equal(spawnArgs[2]['windowsHide'], true);
  assert.equal(spawnArgs[2]['windowsVerbatimArguments'], false);
  assert.equal(spawnArgs[2]['stdio'] instanceof Array, true);
});

test('start：workerEntry/pluginVersion 缺省时 hello 用 0.0.0 且入口可注入', async () => {
  const supervisor = supervisorOf({ workerEntry: 'C:/tmp/fake-worker.mjs' });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  assert.deepEqual(hello.plugin, { name: 'demo-plugin', version: '0.0.0' });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce, pid: 6666 },
  });
  const request = await nextOf(childOf(), (message) => message.kind === 'req', cursor);
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: {},
  });
  await starting;
  const spawnArgs = core.spawn.mock.calls[0] as unknown as [string, readonly string[]];
  assert.equal(spawnArgs[1][spawnArgs[1].length - 2], 'C:/tmp/fake-worker.mjs');
});

test('start：activate 失败 ⇒ state=failed、抛错、metrics 记 crash，stop 走失败收敛', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  await handshake(cursor);
  const request = await nextOf(
    childOf(),
    (message) => message.kind === 'req' && message.method === 'plugin.activate',
    cursor,
  );
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: false,
    error: { code: 'ACTIVATE_DENIED', message: '被拒绝' },
  });
  await assert.rejects(starting, /ACTIVATE_DENIED: 被拒绝/u);
  assert.equal(supervisor.state, 'failed');
  assert.equal(supervisor.snapshot().crashes, 1);
  assert.equal(killer.kill.mock.calls.length, 1);
  const stopping = supervisor.stop();
  assert.equal(killer.kill.mock.calls.length, 2);
  childOf().exit(1, 'SIGKILL');
  await stopping;
  assert.equal(supervisor.state, 'failed');
});

test('start：握手超时 ⇒ ACTIVATION_TIMEOUT（spawnWorker 内计时器）', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 20 });
  const starting = supervisor.start(() => undefined);
  await assert.rejects(starting, /ACTIVATION_TIMEOUT: 握手超时/u);
  assert.equal(supervisor.state, 'failed');
  assert.equal(supervisor.snapshot().crashes, 1);
});

test('stop：未收到退出事件时不得清除旧 Worker 或允许第二次启动', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 20 });
  await assert.rejects(supervisor.start(() => undefined), /ACTIVATION_TIMEOUT/u);
  await assert.rejects(supervisor.stop(), /未确认退出/u);
  await assert.rejects(supervisor.start(() => undefined), /尚未停止/u);
  childOf().exit(1, 'SIGKILL');
  await supervisor.stop();
});

test('start：ready 的 nonce 不匹配 ⇒ VERSION_MISMATCH', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: 'wrong', pid: 1 },
  });
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
  await assert.rejects(starting, /VERSION_MISMATCH: 握手 nonce 不匹配/u);
});

test('invoke：ready 后转发参数（只带可序列化上下文）并返回 Worker 结果', async () => {
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor);
  await assert.rejects(
    supervisor.invoke('echo', callOf(), { ...contextOf(), signal: AbortSignal.abort() }),
    { name: 'CancelledError' },
  );
  const invoking = supervisor.invoke('echo', callOf(), contextOf());
  const request = await nextOf(
    childOf(),
    (message) => message.kind === 'req' && message.method === 'tool.invoke',
    cursor,
  );
  assert.deepEqual(request.params, {
    callId: 'call-1',
    tool: 'echo',
    args: { q: 1 },
    context: { sessionId: 's-1', workspaceRoot: 'C:/ws' },
  });
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: { callId: 'call-1', ok: true, output: 'done' },
  });
  const result = await invoking;
  assert.deepEqual(result, { callId: 'call-1', ok: true, output: 'done' });
  assert.equal(supervisor.snapshot().calls, 1);
});

test('invoke：非 ready 直接拒绝（不排请求）', async () => {
  const supervisor = supervisorOf();
  const result = await supervisor.invoke('echo', callOf(), contextOf());
  assert.equal(result.ok, false);
  assert.equal(result.error, '插件 Worker 不可用');
  assert.equal(core.spawn.mock.calls.length, 0);
});

test('invoke：Worker 回 ok:false ⇒ 失败结果 + metrics failure（不重试）', async () => {
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor);
  const invoking = supervisor.invoke('echo', callOf(), contextOf());
  const request = await nextOf(childOf(), (message) => message.kind === 'req', cursor);
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: false,
    error: { code: 'TOOL_FAILED', message: '炸了' },
  });
  const result = await invoking;
  assert.equal(result.ok, false);
  assert.equal(result.error, '插件调用失败: TOOL_FAILED: 炸了');
  assert.equal(supervisor.snapshot().failures, 1);
});

test('invoke：调用超时 ⇒ fail(CALL_TIMEOUT)、state=failed、失败结果', async () => {
  const supervisor = supervisorOf({ callTimeoutMs: 20 });
  const { cursor } = await startReady(supervisor);
  const invoking = supervisor.invoke('slow', callOf(), contextOf());
  await nextOf(childOf(), (message) => message.kind === 'req', cursor);
  const result = await invoking;
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /插件调用失败: CALL_TIMEOUT: tool.invoke/u);
  assert.equal(supervisor.state, 'failed');
  assert.equal(supervisor.snapshot().crashes, 1);
  const stopping = supervisor.stop();
  childOf().exit(0);
  await stopping;
});

test('stop：先 deactivate（成功）再进程树终止并等待退出 ⇒ stopped', async () => {
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor);
  await assert.rejects(supervisor.start(() => undefined), /尚未停止/u);
  const pending = supervisor.invoke('echo', callOf(), contextOf());
  const stopping = supervisor.stop();
  assert.equal(supervisor.state, 'stopping');
  const request = await nextOf(
    childOf(),
    (message) => message.kind === 'req' && message.method === 'plugin.deactivate',
    cursor,
  );
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: {},
  });
  await vi.waitFor(() => assert.equal(killer.kill.mock.calls.length, 1));
  childOf().exit(0);
  await stopping;
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /Worker 已停止/u);
  assert.equal(supervisor.state, 'stopped');
  // 已停止后再次 stop 是幂等空操作。
  await supervisor.stop();
  assert.equal(killer.kill.mock.calls.length, 1);
});

test('stop：deactivate 失败不阻断强杀', async () => {
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor);
  const stopping = supervisor.stop();
  const request = await nextOf(
    childOf(),
    (message) => message.kind === 'req' && message.method === 'plugin.deactivate',
    cursor,
  );
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: false,
    error: { code: 'DEACTIVATE_FAILED', message: '不理你' },
  });
  await vi.waitFor(() => assert.equal(killer.kill.mock.calls.length, 1));
  childOf().exit(0);
  await stopping;
  assert.equal(supervisor.state, 'stopped');
});

test('帧协议：空行忽略，非法 JSON ⇒ INVALID_FRAME', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  childOf().sendRaw('\n');
  childOf().sendRaw('{not json}\n');
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
  await assert.rejects(starting, /INVALID_FRAME: JSON 解析失败/u);
});

test('帧协议：协议版本/会话不匹配 ⇒ VERSION_MISMATCH', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  childOf().send({ v: 2, session: hello.session, kind: 'evt', method: 'ready' });
  await assert.rejects(starting, /VERSION_MISMATCH: 协议版本\/会话不匹配/u);
});

test('帧协议：单行超过 MAX_FRAME_BYTES ⇒ INVALID_FRAME（读行后仍有上限）', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', { value: 0 });
  const huge = 'x'.repeat(PluginWorkerLimits.MAX_FRAME_BYTES + 1);
  childOf().sendRaw(`${huge}\n`);
  await assert.rejects(starting, /INVALID_FRAME: 帧超过上限/u);
  void hello;
});

test('帧协议：未成行字节超过帧上限 ⇒ 立即 FRAME_TOO_LARGE（不等 readline 整行）', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  childOf().sendRaw('y'.repeat(PluginWorkerLimits.MAX_FRAME_BYTES + 10));
  await assert.rejects(starting, /FRAME_TOO_LARGE/u);
  assert.equal(supervisor.state, 'failed');
});

test('fail 幂等：已 failed 后再收到非法帧不再重复记 crash', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  childOf().sendRaw('{bad}\n');
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
  childOf().sendRaw('{bad-again}\n');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(supervisor.snapshot().crashes, 1);
});

test('cap：无 broker ⇒ capres ok:false UNAUTHORIZED_CAPABILITY', async () => {
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor);
  childOf().send({
    v: 1,
    session: (await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 })).session,
    kind: 'cap',
    id: 99,
    capability: 'fs',
    method: 'read',
    params: { path: 'a.txt' },
  });
  const response = await nextOf(
    childOf(),
    (message) => message.kind === 'capres',
    cursor,
  );
  assert.deepEqual(response, {
    v: 1,
    session: response.session,
    kind: 'capres',
    id: 99,
    ok: false,
    error: { code: 'UNAUTHORIZED_CAPABILITY', message: '未配置能力 broker' },
  });
});

test('重启后重用请求编号，旧进程的能力成功与失败都不得发给新进程', async () => {
  const previous = Promise.withResolvers<string>();
  const rejected = Promise.withResolvers<string>();
  const current = Promise.withResolvers<string>();
  const broker = { call: vi.fn().mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(rejected.promise).mockReturnValueOnce(current.promise) };
  const supervisor = supervisorOf({ broker });
  const { hello } = await startReady(supervisor);
  const request = { v: 1, kind: 'cap', capability: 'fs', method: 'read', params: {}, id: 1 };
  childOf().send({ ...request, session: hello.session });
  childOf().send({ ...request, id: 2, session: hello.session });
  childOf().exit(1);
  await supervisor.stop();
  const second = await startReady(supervisor);
  const active = children[1]!;
  active.send({ ...request, session: second.hello.session });
  assert.equal(broker.call.mock.calls.length, 3);
  previous.resolve('previous');
  rejected.reject(new Error('previous failure'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(active.sent.filter((msg) => msg.kind === 'capres'), []);
  assert.notEqual(hello.session, second.hello.session);
  assert.notEqual(hello.nonce, second.hello.nonce);
  current.resolve('current');
  const response = await nextOf(active, (msg) => msg.kind === 'capres', second.cursor);
  assert.equal(response.session, second.hello.session);
  assert.equal(response.result, 'current');
  active.exit(0);
  await supervisor.stop();
});

test('每次停机独立等待退出，超过宽限期的旧进程事件不改变第三代状态', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  childOf().exit(1);
  await supervisor.stop();
  const registering = Promise.withResolvers<void>();
  const { hello } = await startReady(supervisor, () => registering.promise);
  const old = children[1]!;
  old.send({ v: 1, session: hello.session, kind: 'evt', method: 'tool.register', params: {} });
  old.send({ v: 1, session: hello.session, kind: 'evt', method: 'fault', params: { message: 'offline' } });
  assert.equal(supervisor.state, 'failed');
  vi.useFakeTimers();
  try {
    let finished = false;
    const stopping = assert.rejects(supervisor.stop(), /未确认退出/u).then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(PluginWorkerLimits.SHUTDOWN_GRACE_MS - 1);
    assert.equal(finished, false);
    await vi.advanceTimersByTimeAsync(1);
    await stopping;
    await assert.rejects(supervisor.start(() => undefined), /尚未停止/u);
    old.exit(1);
  } finally {
    vi.useRealTimers();
  }
  const registrations: unknown[] = [];
  const third = await startReady(supervisor, (tool) => registrations.push(tool));
  const kills = killer.kill.mock.calls.length;
  registering.reject(new Error('late registration'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  old.stderr.write('late stderr');
  old.send({ v: 1, session: hello.session, kind: 'evt', method: 'tool.register', params: {} });
  old.emit('error', new Error('late'));
  old.exit(1);
  assert.equal(supervisor.state, 'ready');
  assert.deepEqual(registrations, []);
  assert.equal(killer.kill.mock.calls.length, kills);
  const invoking = supervisor.invoke('echo', callOf(), contextOf());
  const active = children[2]!;
  const req = await nextOf(active, (msg) => msg.method === 'tool.invoke', third.cursor);
  active.send({ v: 1, session: third.hello.session, kind: 'res', id: req.id, ok: true, result: { ok: true } });
  assert.equal((await invoking).ok, true);
  active.exit(0);
  await supervisor.stop();
});

test('cap：broker 成功/失败分别回 capres（错误文本来自 ErrorMessage）', async () => {
  const broker = {
    call: vi
      .fn()
      .mockResolvedValueOnce({ text: 'ok' })
      .mockRejectedValueOnce(new Error('denied by broker')),
  };
  const supervisor = supervisorOf({ broker });
  const { cursor } = await startReady(supervisor);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'cap',
    id: 1,
    capability: 'fs',
    method: 'read',
    params: { path: 'a.txt' },
  });
  const success = await nextOf(childOf(), (m) => m.kind === 'capres', cursor);
  assert.equal(success.ok, true);
  assert.deepEqual(success.result, { text: 'ok' });
  assert.deepEqual(broker.call.mock.calls[0]?.[0], {
    capability: 'fs',
    method: 'read',
    params: { path: 'a.txt' },
  });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'cap',
    id: 2,
    capability: 'fs',
    method: 'write',
    params: { path: 'b.txt' },
  });
  const failure = await nextOf(
    childOf(),
    (m) => m.kind === 'capres' && m.id === 2,
    cursor,
  );
  assert.equal(failure.ok, false);
  assert.deepEqual((failure as unknown as { error?: unknown }).error, {
    code: 'UNAUTHORIZED_CAPABILITY',
    message: 'denied by broker',
  });
});

test('evt tool.register：回调成功即注册；回调抛错 ⇒ INVALID_TOOL 收敛', async () => {
  const registrations: unknown[] = [];
  const supervisor = supervisorOf();
  const { cursor } = await startReady(supervisor, (registration) => {
    registrations.push(registration);
  });
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  const registration = { definition: { name: 'echo' }, handler: 'h1' };
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'tool.register',
    params: registration,
  });
  await vi.waitFor(() => assert.equal(registrations.length, 1));
  assert.deepEqual(registrations[0], registration);
  assert.equal(supervisor.state, 'ready');
  void cursor;
});

test('evt tool.register：注册回调抛错 ⇒ state=failed', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor, () => {
    throw new Error('bad tool');
  });
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'tool.register',
    params: { definition: { name: 'echo' }, handler: 'h1' },
  });
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
  assert.equal(supervisor.snapshot().crashes, 1);
});

test('evt log/fault：日志事件不改变状态；故障事件收敛为 WORKER_CRASHED', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'log',
    params: { message: 'worker says hi' },
  });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'log',
    params: {},
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(supervisor.state, 'ready');
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'fault',
    params: { code: 'BOOM', message: '自报故障' },
  });
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
});

test('evt fault：无 message 时使用兜底文案', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'fault',
    params: { code: 'BOOM' },
  });
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
});

test('evt 未知方法：忽略（状态不变）', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'telemetry',
    params: {},
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(supervisor.state, 'ready');
});

test('未知 kind：忽略', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({ v: 1, session: hello.session, kind: 'future' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(supervisor.state, 'ready');
});

test('evt ready 未带 pid ⇒ 保留 spawn 得到的 pid', async () => {
  const supervisor = supervisorOf();
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  const hello = await nextOf(childOf(), (message) => message.kind === 'hello', cursor);
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce },
  });
  const request = await nextOf(childOf(), (message) => message.kind === 'req', cursor);
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: {},
  });
  await starting;
  assert.equal(supervisor.pid, 4242);
});

test('res 未知 id ⇒ 静默忽略（无在途请求不结算）', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  childOf().send({
    v: 1,
    session: (await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 })).session,
    kind: 'res',
    id: 9999,
    ok: true,
    result: { ignored: true },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(supervisor.state, 'ready');
});

test('stderr：Worker 诊断输出走日志，不影响协议/状态（截断到 500 字符）', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  childOf().stderr.write('worker warning text');
  childOf().stderr.write('z'.repeat(600));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(supervisor.state, 'ready');
});

test('子进程 error 事件 ⇒ WORKER_CRASHED', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().emit('error', new Error('spawn ENOENT'));
  await assert.rejects(starting, /WORKER_CRASHED: spawn ENOENT/u);
});

test('子进程在 ready 后崩溃 ⇒ state=failed 并结算 exitPromise（stop 走 failed 分支）', async () => {
  const supervisor = supervisorOf();
  await startReady(supervisor);
  childOf().exit(3, 'SIGSEGV');
  await vi.waitFor(() => assert.equal(supervisor.state, 'failed'));
  assert.equal(supervisor.snapshot().crashes, 1);
  const stopping = supervisor.stop();
  await stopping;
  assert.equal(supervisor.state, 'failed');
});

test('stdin 写入失败 ⇒ send 捕获并 WORKER_CRASHED', async () => {
  const supervisor = supervisorOf({ activationTimeoutMs: 2_000 });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  childOf().failWrite = true;
  // 第一次写（hello）在 spawn 内已发生；再触发一次写需等握手后的请求，故这里直接注入 ready 失败。
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().failWrite = true;
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce, pid: 1 },
  });
  await assert.rejects(starting, /WORKER_CRASHED: write boom/u);
});

test('sandbox：wrapCommand 生效时经沙箱启动（argv 里仍是 node --plugin-worker）', async () => {
  const calls: string[] = [];
  const sandbox = {
    wrapCommand: (command: string): string => {
      calls.push(command);
      return `sandbox-run ${command}`;
    },
  };
  const supervisor = supervisorOf({ sandbox });
  const starting = supervisor.start(() => undefined);
  skipStart(starting);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', { value: 0 });
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'evt',
    method: 'ready',
    params: { nonce: hello.nonce, pid: 1 },
  });
  const request = await nextOf(childOf(), (m) => m.kind === 'req', { value: 0 });
  childOf().send({
    v: 1,
    session: request.session,
    kind: 'res',
    id: request.id,
    ok: true,
    result: {},
  });
  await starting;
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.includes('--plugin-worker'));
  const spawnArgs = core.spawn.mock.calls[0] as unknown as [string, readonly string[]];
  if (process.platform === 'win32') {
    assert.deepEqual(spawnArgs[1].slice(0, 3), ['/d', '/s', '/c']);
  } else {
    assert.equal(spawnArgs[0], '/bin/sh');
    assert.equal(spawnArgs[1][0], '-c');
  }
});

test('cap：worker 在握手前发能力请求也能被回（send 在 spawn 内已建立）', async () => {
  const broker = { call: vi.fn().mockResolvedValue(42) };
  const supervisor = supervisorOf({ broker });
  const cursor = { value: 0 };
  const starting = supervisor.start(() => undefined);
  const hello = await nextOf(childOf(), (m) => m.kind === 'hello', cursor);
  childOf().send({
    v: 1,
    session: hello.session,
    kind: 'cap',
    id: 7,
    capability: 'store',
    method: 'get',
    params: { key: 'k' },
  });
  const response = await nextOf(childOf(), (m) => m.kind === 'capres', cursor);
  assert.equal(response.ok, true);
  assert.equal(response.result, 42);
    childOf().send({
      v: 1,
      session: hello.session,
      kind: 'evt',
      method: 'ready',
      params: { nonce: hello.nonce, pid: 2 },
    });
    const request = await nextOf(childOf(), (m) => m.kind === 'req', cursor);
    childOf().send({
      v: 1,
      session: request.session,
      kind: 'res',
      id: request.id,
      ok: true,
      result: {},
    });
  await starting;
});


