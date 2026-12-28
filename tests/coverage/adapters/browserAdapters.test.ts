/**
 * 域 A / browser 适配器补测：CDP 客户端、动作执行体、观测、请求守卫、可用性探测与定位。
 *
 * 全部经注入的假 WebSocket / 假 CDP 连接 / 假定位函数驱动，**不启动真实浏览器**。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { BrowserActionKind } from '../../../src/contracts/ports/tool/browserAction/browserActionKind.ts';
import { BrowserAvailability } from '../../../src/kernel/adapters/browser/browserAvailability.ts';
import { BrowserNavigationGuard } from '../../../src/kernel/adapters/browser/browserNavigationGuard.ts';
import { BrowserObservations } from '../../../src/kernel/adapters/browser/browserObservations.ts';
import { BrowserProcessQuery } from '../../../src/kernel/adapters/browser/browserProcessQuery.ts';
import { BrowserRequestGuard } from '../../../src/kernel/adapters/browser/browserRequestGuard.ts';
import type { PlaywrightRouteLike } from '../../../src/kernel/adapters/browser/browserRequestGuard.ts';
import { BrowserSession } from '../../../src/kernel/adapters/browser/browserSession.ts';
import type { ScreenshotRequest } from '../../../src/kernel/adapters/browser/browserSession.ts';
import { CdpBrowserActions } from '../../../src/kernel/adapters/browser/cdpBrowserActions.ts';
import { CdpClient } from '../../../src/kernel/adapters/browser/cdpClient.ts';
import type { WebSocketLike } from '../../../src/kernel/adapters/browser/cdpClient.ts';
import { chromeLocator } from '../../../src/kernel/adapters/browser/chromeLocator.ts';
import type { ChromeLookup } from '../../../src/kernel/adapters/browser/chromeLocator.ts';
import { ChromeProcess } from '../../../src/kernel/adapters/browser/chromeProcess.ts';
import { PngEncoder } from '../../../src/kernel/media/pngEncoder.ts';

const PNG_1X1 = PngEncoder.encode({
  rgba: new Uint8Array([10, 20, 30, 255]),
  width: 1,
  height: 1,
});

const DATA_URL = 'data:text/html,<h1>hi</h1>';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// -------------------------------- 假 WebSocket --------------------------------

class FakeSocket implements WebSocketLike {
  public readonly sent: string[] = [];
  public closed = false;
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();

  public send(data: string): void {
    this.sent.push(data);
  }

  public close(): void {
    this.closed = true;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  public emit(type: string, event?: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

test('CdpClient：构造 / 连接语义与全局 WebSocket 缺失时的 fail-closed', async () => {
  vi.stubGlobal('WebSocket', undefined);
  assert.throws(() => new CdpClient(), /不提供全局 WebSocket/u);
  vi.unstubAllGlobals();

  const socket = new FakeSocket();
  const client = new CdpClient({ webSocket: () => socket, timeoutMs: 1_000 });
  const connecting = client.connect('ws://127.0.0.1:1/devtools/browser/x');
  socket.emit('open');
  await connecting;
  assert.equal(client.constructor.name, 'CdpClient');
});

test('CdpClient：命令回执 resolve / error 字段 reject / 多形态消息', async () => {
  const socket = new FakeSocket();
  const client = new CdpClient({ webSocket: () => socket, timeoutMs: 1_000 });
  const connecting = client.connect('ws://x');
  socket.emit('open');
  await connecting;

  const ok = client.send('Page.enable');
  assert.equal(socket.sent.length, 1);
  socket.emit('message', { data: JSON.stringify({ id: 1, result: { value: 7 } }) });
  assert.deepEqual(await ok, { value: 7 });

  const missingResult = client.send('Runtime.evaluate', {}, 'session-1');
  socket.emit('message', { data: JSON.stringify({ id: 2 }) });
  assert.deepEqual(await missingResult, {});
  assert.match(socket.sent[1] ?? '', /sessionId/u);

  const withErrorObject = client.send('Page.navigate');
  socket.emit('message', { data: JSON.stringify({ id: 3, error: { message: 'bad target' } }) });
  await assert.rejects(withErrorObject, /bad target/u);

  const withErrorScalar = client.send('Page.navigate');
  socket.emit('message', { data: JSON.stringify({ id: 4, error: 'plain-error' }) });
  await assert.rejects(withErrorScalar, /plain-error/u);

  const arrayBuffer = client.send('Runtime.evaluate');
  const arrayBufferBytes = new TextEncoder().encode(
    JSON.stringify({ id: 5, result: { from: 'arraybuffer' } }),
  );
  socket.emit('message', {
    data: arrayBufferBytes.buffer,
  });
  assert.deepEqual(await arrayBuffer, { from: 'arraybuffer' });

  const view = client.send('Runtime.evaluate');
  socket.emit('message', {
    data: new Uint8Array(Buffer.from(JSON.stringify({ id: 6, result: { from: 'view' } }))),
  });
  assert.deepEqual(await view, { from: 'view' });

  // 无法识别的 data 形态 / 非法 JSON / 形如回执但 id 不是数字：一律忽略（不挂起）。
  socket.emit('message', { data: { weird: true } });
  socket.emit('message', { data: '{not-json' });
  socket.emit('message', { data: JSON.stringify({ method: 5 }) });
  socket.emit('message', { data: JSON.stringify({ id: 999, result: 'nobody-waits' }) });

  const badId = client.send('Runtime.evaluate');
  socket.emit('message', { data: JSON.stringify({ id: '7', result: {} }) });
  assert.equal((await Promise.race([badId.then(() => 'settled'), Promise.resolve('pending')])), 'pending');
  client.close();
  await assert.rejects(badId);
});

test('CdpClient：事件订阅 / 退订 / 监听器异常不拖垮通道', async () => {
  const socket = new FakeSocket();
  const client = new CdpClient({ webSocket: () => socket, timeoutMs: 1_000 });
  const connecting = client.connect('ws://x');
  socket.emit('open');
  await connecting;

  const seen: unknown[] = [];
  const off = client.on('Page.loadEventFired', (params) => {
    seen.push(params);
  });
  client.on('Page.loadEventFired', () => {
    throw new Error('listener-boom');
  });
  socket.emit('message', {
    data: JSON.stringify({ method: 'Page.loadEventFired', params: { ts: 1 } }),
  });
  assert.deepEqual(seen, [{ ts: 1 }]);
  off();
  socket.emit('message', {
    data: JSON.stringify({ method: 'Page.loadEventFired', params: { ts: 2 } }),
  });
  assert.deepEqual(seen, [{ ts: 1 }]);
});

test('CdpClient：命令超时 / 发送失败 / 连接失败 / 连接超时 / 关闭后拒绝', async () => {
  const socket = new FakeSocket();
  const client = new CdpClient({ webSocket: () => socket, timeoutMs: 5, connectTimeoutMs: 1_000 });
  const connecting = client.connect('ws://x');
  socket.emit('open');
  await connecting;
  await assert.rejects(client.send('Page.enable'), /命令超时/u);

  const throwingSocket: WebSocketLike = {
    send: () => {
      throw new Error('socket-closed');
    },
    close: () => undefined,
    addEventListener: () => undefined,
  };
  const broken = new CdpClient({
    webSocket: () => throwingSocket,
    timeoutMs: 1_000,
    connectTimeoutMs: 5,
  });
  const brokenConnect = broken.connect('ws://y');
  // 直接触发 open 不可行（替身没有事件面）：用连接超时路径覆盖失败。
  await assert.rejects(brokenConnect, /连接超时/u);

  const errorSocket = new FakeSocket();
  const errorClient = new CdpClient({ webSocket: () => errorSocket, timeoutMs: 1_000 });
  const failed = errorClient.connect('ws://z');
  errorSocket.emit('error');
  await assert.rejects(failed, /连接失败/u);

  const closedSocket = new FakeSocket();
  const closedClient = new CdpClient({ webSocket: () => closedSocket, timeoutMs: 1_000 });
  const closedFailed = closedClient.connect('ws://w');
  closedSocket.emit('close');
  await assert.rejects(closedFailed, /就绪前被关闭/u);

  const unconnected = new CdpClient({ webSocket: () => new FakeSocket() });
  await assert.rejects(unconnected.send('Page.enable'), /尚未连接/u);

  const closing = new FakeSocket();
  const closingClient = new CdpClient({ webSocket: () => closing, timeoutMs: 1_000 });
  const closingConnect = closingClient.connect('ws://v');
  closing.emit('open');
  await closingConnect;
  closingClient.close();
  closingClient.close();
  assert.equal(closing.closed, true);
  await assert.rejects(closingClient.send('Page.enable'), /已关闭/u);
});

test('CdpClient：版本探测（正常 / 非 2xx / 空体 / 超大体）', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);

  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ Browser: 'Chrome/1' })));
  const normal = await CdpClient.version(9222);
  assert.deepEqual(normal, { Browser: 'Chrome/1' });

  fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));
  await assert.rejects(CdpClient.version(9222), /返回 500/u);

  fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
  await assert.rejects(CdpClient.version(9222));

  const huge = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array(1024 * 1024 + 1));
      controller.close();
    },
  });
  fetchMock.mockResolvedValueOnce(new Response(huge, { status: 200 }));
  await assert.rejects(CdpClient.version(9222), /响应过大/u);
});

// ------------------------------ CdpBrowserActions ------------------------------

class FakeActionClient {
  public readonly calls: { method: string; params: unknown; session: string | undefined }[] = [];

  public constructor(private readonly handler: (method: string, params: unknown) => unknown) {}

  public async send(
    method: string,
    params: unknown = {},
    session?: string,
  ): Promise<unknown> {
    this.calls.push({ method, params, session });
    return this.handler(method, params);
  }
}

const actionClientOf = (
  handler: (method: string, params: unknown) => unknown,
): { readonly client: FakeActionClient; readonly actions: CdpBrowserActions; readonly observations: BrowserObservations } => {
  const client = new FakeActionClient(handler);
  const observations = new BrowserObservations();
  const actions = new CdpBrowserActions({
    client: client as unknown as CdpClient,
    session: 'page-1',
    navigate: async (url, waitMs) => `${url}#waited-${String(waitMs)}`,
    observations,
  });
  return { client, actions, observations };
};

const valueClient = (
  value: unknown,
): { readonly client: FakeActionClient; readonly actions: CdpBrowserActions; readonly observations: BrowserObservations } =>
  actionClientOf((method) =>
    method === 'Runtime.evaluate' ? { result: { value } } : {},
  );

test('CdpBrowserActions：goto / click / type / press / scroll 的成功与可恢复失败', async () => {
  const goto = actionClientOf(() => ({}));
  const opened = await goto.actions.act({ kind: 'goto', url: ' https://example.com ' });
  assert.equal(opened.ok, true);
  assert.match(opened.output, /waited-0/u);
  const emptyGoto = await goto.actions.act({ kind: 'goto', url: '   ' });
  assert.equal(emptyGoto.ok, false);

  const okValue = valueClient('OK');
  assert.equal((await okValue.actions.act({ kind: 'click', selector: ' #go ' })).ok, true);
  assert.equal((await okValue.actions.act({ kind: 'type', selector: '#q', text: 'hi' })).ok, true);
  const emptyClick = await okValue.actions.act({ kind: 'click' });
  assert.equal(emptyClick.ok, false);
  const emptyType = await okValue.actions.act({ kind: 'type', selector: '' });
  assert.equal(emptyType.ok, false);

  const notFound = valueClient('NOT_FOUND');
  assert.equal((await notFound.actions.act({ kind: 'click', selector: '.x' })).ok, false);
  assert.equal((await notFound.actions.act({ kind: 'type', selector: '.x', text: 'v' })).ok, false);

  const press = valueClient('OK');
  assert.equal((await press.actions.act({ kind: 'press', key: 'Enter' })).ok, true);
  assert.equal((await press.actions.act({ kind: 'press', key: 'Unmapped' })).ok, true);
  const emptyPress = await press.actions.act({ kind: 'press', key: '  ' });
  assert.equal(emptyPress.ok, false);
  const keyCalls = press.client.calls.filter((call) => call.method === 'Input.dispatchKeyEvent');
  assert.equal(keyCalls.length, 4);
  assert.match(JSON.stringify(keyCalls[0]?.params), /"windowsVirtualKeyCode":13/u);

  const scroll = valueClient('OK');
  const scrolled = await scroll.actions.act({ kind: 'scroll', dx: 10, dy: 20 });
  assert.equal(scrolled.ok, true);
  const nanScroll = await scroll.actions.act({
    kind: 'scroll',
    dx: Number.NaN,
    dy: Number.POSITIVE_INFINITY,
  });
  assert.match(nanScroll.output, /dx=0 dy=0/u);
});

test('CdpBrowserActions：wait_for 选中目标 / 超时 / 参数缺失', async () => {
  const found = valueClient('FOUND');
  const bySelector = await found.actions.act({
    kind: 'wait_for',
    selector: '#app',
    timeoutMs: 1_000,
  });
  assert.equal(bySelector.ok, true);
  const byText = await found.actions.act({ kind: 'wait_for', text: 'done', timeoutMs: 1_000 });
  assert.equal(byText.ok, true);
  const missing = await found.actions.act({ kind: 'wait_for' });
  assert.equal(missing.ok, false);

  const never = valueClient('NO');
  const timedOut = await never.actions.act({ kind: 'wait_for', selector: '#x', timeoutMs: 100 });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.output, /等待超时/u);
});

test('CdpBrowserActions：aria_snapshot 归一化 / 上限 / 空树；console 与 network 直读', async () => {
  const tree = {
    nodes: [
      { ignored: true, role: { value: 'ignored' }, name: { value: 'x' } },
      { role: { value: 'button' }, name: { value: 'Save' } },
      { role: { value: 'heading' } },
      { name: { value: 'orphan name' } },
      { role: { value: 42 }, name: { value: 42 } },
    ],
  };
  const snapshot = actionClientOf((method) =>
    method === 'Accessibility.getFullAXTree' ? tree : {},
  );
  const rendered = await snapshot.actions.act({ kind: 'aria_snapshot' });
  assert.equal(rendered.ok, true);
  assert.match(rendered.output, /button: Save/u);
  assert.match(rendered.output, /heading/u);
  assert.match(rendered.output, /orphan name/u);
  assert.doesNotMatch(rendered.output, /ignored/u);

  const emptyTree = actionClientOf(() => ({ nodes: [] }));
  assert.match((await emptyTree.actions.act({ kind: 'aria_snapshot' })).output, /无可访问性节点/u);

  const many = actionClientOf(() => ({
    nodes: Array.from({ length: 250 }, (_unused, index) => ({
      role: { value: 'item' },
      name: { value: `n${String(index)}` },
    })),
  }));
  const lines = (await many.actions.act({ kind: 'aria_snapshot' })).output.split('\n');
  assert.equal(lines.length, 200);

  const observations = new BrowserObservations();
  observations.console({ type: 'log', args: [{ value: 'hello' }] });
  observations.networkFailure({ errorText: 'ECONNRESET' });
  const obsActions = new CdpBrowserActions({
    client: new FakeActionClient(() => ({})) as unknown as CdpClient,
    session: 's',
    navigate: async (url) => url,
    observations,
  });
  assert.match((await obsActions.act({ kind: 'console' })).output, /hello/u);
  assert.match((await obsActions.act({ kind: 'network' })).output, /ECONNRESET/u);

  const unsupported = await obsActions.act({ kind: 'bogus' as BrowserActionKind });
  assert.equal(unsupported.ok, false);

  const exploding = actionClientOf(() => {
    throw new Error('cdp-down');
  });
  const caught = await exploding.actions.act({ kind: 'aria_snapshot' });
  assert.equal(caught.ok, false);
  assert.match(caught.output, /cdp-down/u);

  const nonString = valueClient(42);
  const scrolled = await nonString.actions.act({ kind: 'scroll', dx: 1, dy: 2 });
  assert.equal(scrolled.ok, true);
});

// ------------------------------ BrowserObservations ------------------------------

test('BrowserObservations：console 多形态、失败网络、条数与字符上限', () => {
  const observations = new BrowserObservations();
  assert.equal(observations.consoleOutput(), '（无 console 输出）');
  assert.equal(observations.networkOutput(), '（无失败请求）');

  observations.console({
    type: 'warn',
    args: [{ value: 'a' }, { description: 'b' }, {}, { value: 'c' }],
  });
  observations.console({ args: [{ value: 'no-type' }] });
  observations.console({ type: 7, args: [{ value: 'bad-type' }] });
  const consoleText = observations.consoleOutput();
  assert.match(consoleText, /\[warn\] a b c/u);
  assert.match(consoleText, /\[log\] no-type/u);

  observations.networkFailure({ blockedReason: 'csp' });
  observations.networkFailure({});
  observations.networkStatus({ response: { status: 200, url: 'https://ok' } });
  observations.networkStatus({ response: { status: 404, url: 'https://missing' } });
  observations.networkStatus({ response: { status: 500 } });
  observations.networkStatus({});
  const networkText = observations.networkOutput();
  assert.match(networkText, /csp/u);
  assert.match(networkText, /unknown/u);
  assert.match(networkText, /404 https:\/\/missing/u);
  assert.match(networkText, /500 /u);

  for (let index = 0; index < 100; index += 1) {
    observations.console({ type: 'log', args: [{ value: `line-${String(index)}` }] });
  }
  const bounded = observations.consoleOutput().split('\n');
  assert.equal(bounded.length, 80);
  assert.match(bounded[79] ?? '', /line-99/u);

  observations.console({ type: 'log', args: [{ value: 'x'.repeat(2_500) }] });
  const longLine = observations.consoleOutput().split('\n').pop() ?? '';
  assert.ok(longLine.length <= 2_000 + '…[单条已截断]'.length);
  assert.match(longLine, /单条已截断/u);
});

// ------------------------------ BrowserRequestGuard ------------------------------

const navigationStub = (
  verdict: (url: string) => Promise<string | undefined> | string | undefined,
): BrowserNavigationGuard =>
  ({ denyReasonForRequest: async (url: string) => verdict(url) }) as unknown as BrowserNavigationGuard;

test('BrowserRequestGuard：拒绝缓存 / 允许重判 / fail-closed / 缓存上限清空', async () => {
  let calls = 0;
  const guard = new BrowserRequestGuard(
    navigationStub((url) => {
      calls += 1;
      return url.includes('blocked') ? 'denied' : undefined;
    }),
  );
  // 2026-12-12 CR5：允许判定不缓存（DNS rebinding），拒绝判定缓存。
  assert.equal(await guard.verdictOf('https://ok'), undefined);
  assert.equal(await guard.verdictOf('https://ok'), undefined);
  assert.equal(calls, 2);
  assert.equal(await guard.verdictOf('https://blocked'), 'denied');
  assert.equal(await guard.verdictOf('https://blocked'), 'denied');
  assert.equal(calls, 3, '拒绝只判一次');

  const throwing = new BrowserRequestGuard(
    navigationStub(() => {
      throw new Error('dns-boom');
    }),
  );
  assert.match((await throwing.verdictOf('https://x')) ?? '', /fail-closed.*dns-boom/u);

  const nonError = new BrowserRequestGuard(navigationStub(() => Promise.reject('raw')));
  assert.match((await nonError.verdictOf('https://y')) ?? '', /fail-closed.*raw/u);

  let allowCalls = 0;
  const cache = new BrowserRequestGuard(
    navigationStub(() => {
      allowCalls += 1;
      return undefined;
    }),
  );
  for (let index = 0; index < BrowserRequestGuard.MAX_CACHED_URLS + 1; index += 1) {
    await cache.verdictOf(`https://site-${String(index)}`);
  }
  assert.equal(allowCalls, BrowserRequestGuard.MAX_CACHED_URLS + 1);
});

test('BrowserRequestGuard：CDP Fetch 启用成功 / 不可用 / 拦截派发', async () => {
  const guard = new BrowserRequestGuard(navigationStub((url) =>
    url === '' || url.includes('blocked') ? 'no' : undefined,
  ));
  const listeners = new Map<string, (params: unknown) => void>();
  const calls: { method: string; params: unknown }[] = [];
  let detached = 0;
  const client = {
    on: (method: string, listener: (params: unknown) => void) => {
      listeners.set(method, listener);
      return () => {
        detached += 1;
      };
    },
    send: async (method: string, params: unknown) => {
      if (method === 'Fetch.enable' && failEnable !== undefined) throw failEnable;
      if (method === 'Fetch.continueRequest' && failContinue !== undefined) throw failContinue;
      calls.push({ method, params });
      return {};
    },
  } as unknown as CdpClient;
  let failEnable: unknown;
  let failContinue: unknown;

  assert.equal(await guard.attachCdp(client, 'page-1'), true);
  const paused = listeners.get('Fetch.requestPaused');
  assert.equal(typeof paused, 'function');

  paused?.({ requestId: 'r1', request: { url: 'https://allowed' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(calls.some((call) => call.method === 'Fetch.continueRequest'));

  paused?.({ requestId: 'r2', request: { url: 'https://blocked' } });
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(calls.some((call) => call.method === 'Fetch.failRequest'));

  const before = calls.length;
  paused?.({ request: { url: 'https://no-request-id' } });
  await Promise.resolve();
  assert.equal(calls.length, before);

  paused?.({ requestId: 'no-url' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.at(-1), {
    method: 'Fetch.failRequest', params: { requestId: 'no-url', errorReason: 'BlockedByClient' },
  });

  const verdict = vi.spyOn(guard, 'verdictOf');
  for (const fault of [new Error('guard failure'), 'guard unavailable']) {
    verdict.mockRejectedValueOnce(fault);
    const requestId = String(fault);
    paused?.({ requestId, request: { url: 'https://allowed' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(calls.at(-1), {
      method: 'Fetch.failRequest', params: { requestId, errorReason: 'BlockedByClient' },
    });
  }
  verdict.mockRestore();

  for (const fault of [new Error('session-gone'), 'disconnected']) {
    failContinue = fault;
    paused?.({ requestId: 'r3', request: { url: 'https://allowed-again' } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    failContinue = undefined;
    const previous = detached;
    failEnable = fault;
    assert.equal(await guard.attachCdp(client, undefined), false);
    assert.equal(detached, previous + 1);
  }
});

test('BrowserRequestGuard：Playwright route 不可用 / 拒绝 / 放行', async () => {
  const guard = new BrowserRequestGuard(navigationStub((url) => (url.includes('blocked') ? 'no' : undefined)));
  assert.equal(await guard.attachPlaywright({}), false);

  let handler: ((route: PlaywrightRouteLike) => void | Promise<void>) | undefined;
  const page = {
    route: (_pattern: string, callback: (route: PlaywrightRouteLike) => void | Promise<void>) => {
      handler = callback;
    },
  };
  assert.equal(await guard.attachPlaywright(page), true);
  const routeOf = (url: string, fail = false): PlaywrightRouteLike & { aborted: string[]; continued: number } => {
    const state = {
      aborted: [] as string[],
      continued: 0,
    };
    return Object.assign(state, {
      request: () => ({ url: () => url }),
      continue: async () => {
        state.continued += 1;
        if (fail) throw new Error('gone');
      },
      abort: async (code?: string) => {
        state.aborted.push(code ?? '');
        if (fail) throw new Error('gone');
      },
    });
  };
  const denied = routeOf('https://blocked');
  await handler?.(denied);
  assert.deepEqual(denied.aborted, ['blockedbyclient']);
  const allowed = routeOf('https://ok');
  await handler?.(allowed);
  assert.equal(allowed.continued, 1);
  const failing = routeOf('https://blocked-2', true);
  await handler?.(failing);
  assert.deepEqual(failing.aborted, ['blockedbyclient']);
});

// ------------------------------ BrowserAvailability ------------------------------

test('BrowserAvailability：有浏览器 / 无浏览器（含候选清单截断）', async () => {
  assert.equal(BrowserAvailability.ENDPOINT_ENV, 'ATTESTKERN_CDP_ENDPOINT');
  const found = await BrowserAvailability.probe({
    env: {},
    locate: (): ChromeLookup => ({ executable: '/opt/chrome', searched: ['/opt/chrome'] }),
  });
  assert.equal(found.available, true);
  assert.equal(found.endpoint, null);
  assert.match(found.reason, /headless/u);

  const missing = await BrowserAvailability.probe({
    env: {},
    locate: (): ChromeLookup => ({
      executable: null,
      searched: Array.from({ length: 10 }, (_unused, index) => `/p${String(index)}`),
    }),
  });
  assert.equal(missing.available, false);
  assert.equal(missing.kind, 'chrome-missing');
  assert.match(missing.reason, /\.\.\.|…/u);
  assert.match(missing.reason, /已查找/u);

  const noCandidates = await BrowserAvailability.probe({
    env: {},
    locate: (): ChromeLookup => ({ executable: null, searched: [] }),
  });
  assert.match(noCandidates.reason, /\(无候选\)/u);
});

test('BrowserAvailability：外部端点探测成功 / 各类失败归类', async () => {
  const lookup = (): ChromeLookup => ({ executable: null, searched: [] });
  const ok = await BrowserAvailability.probe({
    endpoint: 'ws://127.0.0.1:9222/devtools/browser/x',
    env: {},
    locate: lookup,
    probeEndpoint: async () => undefined,
  });
  assert.equal(ok.available, true);
  assert.equal(ok.kind, null);
  assert.match(ok.reason, /外部 CDP 端点可用/u);

  const fromEnv = await BrowserAvailability.probe({
    env: { ATTESTKERN_CDP_ENDPOINT: 'http://127.0.0.1:9222' },
    locate: lookup,
    probeEndpoint: async () => undefined,
  });
  assert.equal(fromEnv.endpoint, 'http://127.0.0.1:9222');

  const emptyEndpoint = await BrowserAvailability.probe({
    endpoint: '   ',
    env: {},
    locate: lookup,
    probeEndpoint: async () => undefined,
  });
  assert.equal(emptyEndpoint.kind, 'chrome-missing');

  const cases: { readonly error: unknown; readonly kind: string }[] = [
    { error: new Error('未找到 Chrome/Edge 可执行文件'), kind: 'chrome-missing' },
    { error: Object.assign(new Error('whatever'), { name: 'AbortError' }), kind: 'cdp-timeout' },
    { error: new Error('CDP WebSocket 连接失败'), kind: 'cdp-unreachable' },
    { error: new Error('mystery'), kind: 'cdp-unreachable' },
  ];
  for (const item of cases) {
    const report = await BrowserAvailability.probe({
      endpoint: 'http://127.0.0.1:1',
      env: {},
      locate: lookup,
      probeEndpoint: async () => {
        throw item.error;
      },
    });
    assert.equal(report.available, false);
    assert.equal(report.kind, item.kind);
  }

  assert.match(BrowserAvailability.advice('cdp-timeout'), /探测超时/u);
  assert.match(BrowserAvailability.advice('unknown'), /未知失败/u);
});

test('BrowserAvailability：versionUrl 换算 / 分类 / 默认自检走 fetch', async () => {
  assert.match(BrowserAvailability.versionUrl('http://host:1///'), /^http:\/\/host:1\/json\/version/u);
  assert.match(BrowserAvailability.versionUrl('ws://host:2/devtools/browser/x'), /^http:\/\/host:2/u);
  assert.match(BrowserAvailability.versionUrl('wss://host:3/devtools/browser/x'), /^https:\/\/host:3/u);

  assert.equal(BrowserAvailability.classifyError(new Error('超时')), 'cdp-timeout');
  assert.equal(BrowserAvailability.classifyError(new Error('timed out')), 'cdp-timeout');
  assert.equal(BrowserAvailability.classifyError(new Error('WebSocket 断')), 'cdp-unreachable');
  assert.equal(BrowserAvailability.classifyError('raw'), 'unknown');

  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
  const healthy = await BrowserAvailability.probe({
    endpoint: 'http://127.0.0.1:1',
    env: {},
    locate: () => ({ executable: null, searched: [] }),
    timeoutMs: 1_000,
  });
  assert.equal(healthy.available, true);

  fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
  const unhealthy = await BrowserAvailability.probe({
    endpoint: 'http://127.0.0.1:1',
    env: {},
    locate: () => ({ executable: null, searched: [] }),
    timeoutMs: 1_000,
  });
  assert.equal(unhealthy.kind, 'cdp-unreachable');
  assert.match(unhealthy.reason, /HTTP 503/u);
});

// ------------------------------ ChromeLocator ------------------------------

test('ChromeLocator：候选顺序 / 去重 / 平台已知路径 / PATH 扫描', () => {
  const win = chromeLocator.candidates({
    explicit: ' C:/explicit/chrome.exe ',
    env: {
      ATTESTKERN_CHROME_PATH: 'C:/env/chrome.exe',
      CHROME_PATH: 'C:/env2/chrome.exe',
      LOCALAPPDATA: 'C:/Users/u/AppData/Local',
      PROGRAMFILES: 'C:/PF',
      'PROGRAMFILES(X86)': 'C:/PF86',
    },
    platform: 'win32',
  });
  assert.equal(win[0], 'C:/explicit/chrome.exe');
  assert.equal(win[1], 'C:/env/chrome.exe');
  assert.equal(win[2], 'C:/env2/chrome.exe');
  assert.ok(win.some((path) => path.includes('LOCALAPPDATA') === false && path.endsWith('chrome.exe')));

  const winLocalMissing = chromeLocator.candidates({
    env: { PROGRAMFILES: 'C:/PF', 'PROGRAMFILES(X86)': 'C:/PF86' },
    platform: 'win32',
  });
  assert.ok(winLocalMissing.every((path) => path !== ''));

  const mac = chromeLocator.candidates({ env: {}, platform: 'darwin' });
  assert.ok(mac.some((path) => path.includes('Google Chrome.app')));

  const linuxBin = join('/usr/local/bin');
  const linux = chromeLocator.candidates({
    env: { PATH: linuxBin },
    platform: 'linux',
    pathCommands: ['chrome-x'],
  });
  assert.ok(linux.includes(join(linuxBin, 'chrome-x')));

  const dup = chromeLocator.candidates({
    explicit: join('/usr/bin', 'chromium'),
    env: { PATH: '' },
    platform: 'linux',
  });
  assert.equal(dup.filter((path) => path === join('/usr/bin', 'chromium')).length, 1);
});

test('ChromeLocator：locate 命中 / 未命中；注入存在性判定', () => {
  const hit = chromeLocator.locate({
    explicit: '/opt/chrome',
    env: {},
    platform: 'linux',
    exists: (path) => path === '/opt/chrome',
  });
  assert.equal(hit.executable, '/opt/chrome');
  assert.ok(hit.searched.includes('/opt/chrome'));

  const miss = chromeLocator.locate({
    env: {},
    platform: 'linux',
    exists: () => false,
  });
  assert.equal(miss.executable, null);
  assert.ok(miss.searched.length > 0);
});

// ------------------------------ BrowserProcessQuery ------------------------------

test('BrowserProcessQuery：进程名派生 / 脚本 / CIM 输出解析', () => {
  assert.equal(BrowserProcessQuery.processNameOf('C:\\Program Files\\Edge\\msedge.exe'), 'msedge.exe');
  assert.equal(BrowserProcessQuery.processNameOf('/usr/bin/chromium'), 'chromium');
  assert.equal(BrowserProcessQuery.processNameOf("it's-chrome"), "it''s-chrome");
  assert.match(BrowserProcessQuery.scriptFor('C:\\x\\msedge.exe'), /Name='msedge\.exe'/u);

  assert.deepEqual(BrowserProcessQuery.pidsFrom('   ', 'C:\\data'), []);
  assert.deepEqual(BrowserProcessQuery.pidsFrom('not-json', 'C:\\data'), []);
  assert.deepEqual(
    BrowserProcessQuery.pidsFrom(
      JSON.stringify({ ProcessId: 4, CommandLine: 'chrome --user-data-dir=c:\\DATA' }),
      'C:\\data',
    ),
    [4],
  );
  assert.deepEqual(
    BrowserProcessQuery.pidsFrom(
      JSON.stringify([
        { ProcessId: 10, CommandLine: '--user-data-dir=C:\\DATA\\profile' },
        { ProcessId: 11, CommandLine: '--other' },
        { ProcessId: 0, CommandLine: '--user-data-dir=c:\\data' },
        { ProcessId: 12 },
        null,
        'text',
      ]),
      'C:\\data',
    ),
    [10],
  );
});

// ------------------------------ BrowserSession ------------------------------

interface FakeLaunchResult {
  readonly webSocketUrl: string;
  readonly port: number;
}

class FakeChromeProcess {
  public static instances: FakeChromeProcess[] = [];
  public killed = 0;
  public launched = 0;
  public constructor(public readonly options: { readonly executable: string; readonly userDataDir: string }) {
    FakeChromeProcess.instances.push(this);
  }

  public async launch(): Promise<FakeLaunchResult> {
    this.launched += 1;
    return { webSocketUrl: 'ws://127.0.0.1:1234/devtools/browser/x', port: 1234 };
  }

  public kill(): void {
    this.killed += 1;
  }
}

class FakeSessionCdp {
  public readonly calls: { method: string; params: unknown; session: string | undefined }[] = [];
  public readonly listeners = new Map<string, ((params: unknown) => void)[]>();
  public closed = false;
  public readonly missingTargetId: boolean;
  public readonly missingSessionId: boolean;
  public readonly failCapture: boolean;
  public readonly fireLoad: boolean;

  public constructor(
    options: {
      readonly missingTargetId?: boolean;
      readonly missingSessionId?: boolean;
      readonly failCapture?: boolean;
      readonly fireLoad?: boolean;
    } = {},
  ) {
    this.missingTargetId = options.missingTargetId ?? false;
    this.missingSessionId = options.missingSessionId ?? false;
    this.failCapture = options.failCapture ?? false;
    this.fireLoad = options.fireLoad ?? true;
  }

  public async send(
    method: string,
    params: unknown = {},
    session?: string,
  ): Promise<unknown> {
    this.calls.push({ method, params, session });
    if (method === 'Runtime.enable') throw new Error('not-supported');
    if (method === 'Target.createTarget') {
      return this.missingTargetId ? {} : { targetId: 'target-1' };
    }
    if (method === 'Target.attachToTarget') {
      return this.missingSessionId ? {} : { sessionId: 'page-1' };
    }
    if (method === 'Page.navigate') {
      if (this.fireLoad) {
        for (const listener of this.listeners.get('Page.loadEventFired') ?? []) {
          listener({});
        }
      }
      return {};
    }
    if (method === 'Page.captureScreenshot') {
      return this.failCapture ? {} : { data: PNG_1X1.toString('base64') };
    }
    if (method === 'Runtime.evaluate') {
      const expression = (params as { expression?: string }).expression ?? '';
      if (expression === 'document.title') return { result: { value: 'Example' } };
      if (expression === 'location.href') return { result: { value: 'https://final.example/' } };
      return { result: { value: 42 } };
    }
    if (method === 'Page.close') return {};
    return {};
  }

  public on(method: string, listener: (params: unknown) => void): () => void {
    const list = this.listeners.get(method) ?? [];
    list.push(listener);
    this.listeners.set(method, list);
    return () => {
      const current = this.listeners.get(method) ?? [];
      this.listeners.set(
        method,
        current.filter((item) => item !== listener),
      );
    };
  }

  public close(): void {
    this.closed = true;
  }
}

const sessionOf = (
  options: {
    readonly locate?: () => ChromeLookup;
    readonly cdp?: FakeSessionCdp;
    readonly loadTimeoutMs?: number;
  } = {},
): { readonly session: BrowserSession; readonly cdp: FakeSessionCdp } => {
  const cdp = options.cdp ?? new FakeSessionCdp();
  FakeChromeProcess.instances = [];
  const session = new BrowserSession({
    locate: options.locate ?? ((): ChromeLookup => ({ executable: '/fake/chrome', searched: ['/fake/chrome'] })),
    createProcess: (processOptions) => new FakeChromeProcess(processOptions),
    connectCdp: async () => cdp as unknown as CdpClient,
    ...(options.loadTimeoutMs !== undefined ? { loadTimeoutMs: options.loadTimeoutMs } : {}),
  });
  return { session, cdp };
};

const screenshotOf = (overrides: Partial<ScreenshotRequest> = {}): ScreenshotRequest => ({
  url: DATA_URL,
  width: 1280,
  height: 720,
  fullPage: true,
  waitMs: 0,
  ...overrides,
});

test('BrowserSession：截图链路（视口 / 导航 / 抓图 / 标题）与关闭清理', async () => {
  const { session, cdp } = sessionOf();
  const shot = await session.screenshot(screenshotOf({ waitMs: 1 }));
  assert.equal(shot.width, 1);
  assert.equal(shot.height, 1);
  assert.equal(shot.finalUrl, 'https://final.example/');
  assert.equal(shot.title, 'Example');
  const methods = cdp.calls.map((call) => call.method);
  assert.ok(methods.includes('Emulation.setDeviceMetricsOverride'));
  assert.ok(methods.includes('Page.enable'));
  assert.ok(methods.includes('Page.navigate'));
  assert.ok(methods.includes('Page.captureScreenshot'));
  assert.equal(FakeChromeProcess.instances[0]?.killed, 0);

  const acted = await session.act({ kind: 'goto', url: DATA_URL });
  assert.equal(acted.ok, true);

  await session.close();
  assert.equal(cdp.closed, true);
  assert.equal(FakeChromeProcess.instances[0]?.killed, 1);
  await session.close();
  assert.equal(FakeChromeProcess.instances[0]?.killed, 1);
  await assert.rejects(session.screenshot(screenshotOf()), /浏览器会话已关闭/u);
});

test('BrowserSession：导航被 egress 拒绝时如实抛错', async () => {
  const { session } = sessionOf();
  await assert.rejects(
    session.screenshot(screenshotOf({ url: 'http://169.254.169.254/latest/meta-data' })),
    /egress 拦截/u,
  );
  await session.close();
});

test('BrowserSession：定位不到浏览器 / 启动中失败 / targetId 缺失 / sessionId 缺失', async () => {
  const missing = sessionOf({
    locate: (): ChromeLookup => ({
      executable: null,
      searched: Array.from({ length: 10 }, (_unused, index) => `/candidate-${String(index)}`),
    }),
  });
  await assert.rejects(missing.session.screenshot(screenshotOf()), /未找到 Chrome\/Edge/u);
  await assert.rejects(missing.session.screenshot(screenshotOf()), /已尝试：/u);

  const startupFailure = new BrowserSession({
    locate: (): ChromeLookup => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: (processOptions) => new FakeChromeProcess(processOptions),
    connectCdp: async () => {
      throw new Error('ws-refused');
    },
  });
  FakeChromeProcess.instances = [];
  await assert.rejects(startupFailure.screenshot(screenshotOf()), /ws-refused/u);
  assert.equal(FakeChromeProcess.instances[0]?.killed, 1);

  const noTarget = sessionOf({ cdp: new FakeSessionCdp({ missingTargetId: true }) });
  await assert.rejects(noTarget.session.screenshot(screenshotOf()), /targetId/u);

  const noSession = sessionOf({ cdp: new FakeSessionCdp({ missingSessionId: true }) });
  await assert.rejects(noSession.session.screenshot(screenshotOf()), /sessionId/u);
});

test('BrowserSession：缺图数据 / 标题失败 / 加载事件缺席时超时后继续截图', async () => {
  const noData = sessionOf({ cdp: new FakeSessionCdp({ failCapture: true }) });
  await assert.rejects(noData.session.screenshot(screenshotOf()), /未返回图像数据/u);

  const silent = sessionOf({ cdp: new FakeSessionCdp({ fireLoad: false }), loadTimeoutMs: 1 });
  const shot = await silent.session.screenshot(screenshotOf());
  assert.equal(shot.width, 1);

  const titleFails = new FakeSessionCdp();
  const originalSend = titleFails.send.bind(titleFails);
  titleFails.send = async (method, params = {}, session) => {
    if (method === 'Runtime.evaluate' && (params as { expression?: string }).expression === 'document.title') {
      throw new Error('no-title');
    }
    return originalSend(method, params, session);
  };
  const { session } = sessionOf({ cdp: titleFails });
  const title = await session.screenshot(screenshotOf());
  assert.equal(title.title, '');
});

// ------------------------------ ChromeProcess ------------------------------

test('ChromeProcess：启动失败（提前退出或超时）后回收，kill 幂等', async () => {  const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-a-'));
  try {
    const chrome = new ChromeProcess({
      executable: process.execPath,
      userDataDir,
      launchTimeoutMs: 500,
    });
    await assert.rejects(chrome.launch(), /浏览器进程提前退出|浏览器未在/u);
    chrome.kill();
    chrome.kill();
    assert.equal(chrome.constructor.name, 'ChromeProcess');
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}, 20_000);

// ------------------------------ BrowserNavigationGuard ------------------------------

test('BrowserNavigationGuard：空地址 / 非法地址 / data / 协议白名单（页面内请求）', async () => {
  const guard = new BrowserNavigationGuard({ ssrf: { allowPrivate: false, allowMetadata: false } });
  assert.match((await guard.denyReasonOf('   ')) ?? '', /不能为空/u);
  assert.match((await guard.denyReasonOf('not a url')) ?? '', /非法导航地址/u);
  assert.equal(await guard.denyReasonOf('data:text/html,x'), undefined);
  assert.match((await guard.denyReasonForRequest('')) ?? '', /请求地址不能为空/u);
  assert.match((await guard.denyReasonForRequest('nope')) ?? '', /非法请求地址/u);
  assert.equal(await guard.denyReasonForRequest('blob:https://example.com/id'), undefined);
  assert.equal(await guard.denyReasonForRequest('about:blank'), undefined);
  assert.match((await guard.denyReasonForRequest('file:///etc/passwd')) ?? '', /不支持的请求协议/u);
});
