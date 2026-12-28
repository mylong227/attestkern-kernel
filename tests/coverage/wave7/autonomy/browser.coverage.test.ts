/**
 * wave7 补测 · 浏览器域（BrowserSession / CdpClient）。
 *
 * **不起真实浏览器 / 不连网络**：定位、进程、CDP 连接全部注入桩；
 * 导航目标用 `data:` 协议（守卫放行且不做出站解析）。
 *
 * - BrowserSession：找不到浏览器 / 启动参数与超时透传 / 关闭期协议失败与目录删除失败 /
 *   `requireClient`·`requireSession` 的 fail-closed、缺省 ChromeProcess 与 CdpClient 装配；
 * - CdpClient：缺省 WebSocket 工厂、全局 WebSocket 缺失、连接重复结算、命令发送失败、
 *   关闭时 socket 抛错、未知事件名（无监听器）派发。
 */
import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { BrowserSession } from '../../../../src/kernel/adapters/browser/browserSession.ts';
import { CdpClient } from '../../../../src/kernel/adapters/browser/cdpClient.ts';
import { ChromeProcess } from '../../../../src/kernel/adapters/browser/chromeProcess.ts';
import { chromeLocator } from '../../../../src/kernel/adapters/browser/chromeLocator.ts';
import { PngEncoder } from '../../../../src/kernel/media/pngEncoder.ts';
import type { ChromeLookup } from '../../../../src/kernel/adapters/browser/chromeLocator.ts';
import type { ChromeProcessLike } from '../../../../src/kernel/adapters/browser/browserSession.ts';
import type { CdpClient as CdpClientType } from '../../../../src/kernel/adapters/browser/cdpClient.ts';
import type { WebSocketLike } from '../../../../src/kernel/adapters/browser/cdpClient.ts';

const roots: string[] = [];

/** 假浏览器进程（只满足接口，不 spawn）。 */
const chromeOf = (kill: () => void = () => undefined): (() => ChromeProcessLike) => () =>
  ({ launch: async () => ({ webSocketUrl: 'ws://fake' } as never), kill });

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 事件监听器表。 */
class ListenerBag {
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  public add(type: string, listener: (...args: unknown[]) => void): void {
    const set = this.listeners.get(type) ?? new Set<(...args: unknown[]) => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  public remove(type: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public emit(type: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(...args);
  }
}

/** 假 WebSocket。 */
class FakeSocket {
  public readonly sent: string[] = [];
  public sendThrows = false;
  public closeThrows = false;
  private readonly bag = new ListenerBag();

  public addEventListener(type: string, listener: (...args: unknown[]) => void): void {
    this.bag.add(type, listener);
  }

  public removeEventListener(type: string, listener: (...args: unknown[]) => void): void {
    this.bag.remove(type, listener);
  }

  public send(payload: string): void {
    if (this.sendThrows) throw new Error('socket 已断');
    this.sent.push(payload);
  }

  public close(): void {
    if (this.closeThrows) throw new Error('已断开');
  }

  public emit(type: string, ...args: unknown[]): void {
    this.bag.emit(type, ...args);
  }
}

test('CdpClient：缺省 WebSocket 工厂可用；全局 WebSocket 缺失时 fail-closed', () => {
  const client = new CdpClient();
  assert.equal(client instanceof CdpClient, true);
  vi.stubGlobal('WebSocket', undefined);
  try {
    assert.throws(() => new CdpClient(), /不提供全局 WebSocket/u);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('CdpClient：缺省工厂真正构造 WebSocket（stub 全局构造器，不连网）', async () => {
  const socket = new FakeSocket();
  class StubWebSocket {
    public constructor() {
      return socket;
    }
  }
  vi.stubGlobal('WebSocket', StubWebSocket);
  try {
    const client = new CdpClient();
    const connecting = client.connect('ws://fake');
    socket.emit('open');
    await connecting;
    assert.equal(socket.sent.length, 0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test('CdpClient：连接重复结算不重复 resolve；发送失败与关闭失败都走兜底分支', async () => {
  const socket = new FakeSocket();
  const client = new CdpClient({ webSocket: () => socket as unknown as WebSocketLike });
  const connecting = client.connect('ws://fake');
  socket.emit('open');
  await connecting;
  socket.emit('open');
  socket.emit('error');
  assert.equal(socket.sent.length, 0);

  socket.sendThrows = true;
  await assert.rejects(() => client.send('Page.enable', {}, 's1'), /发送失败/u);

  socket.closeThrows = true;
  client.close();
  socket.emit('message', { data: JSON.stringify({ method: 'Unknown.method', params: {} }) });
  socket.emit('message', { data: 'not-json' });
  await assert.rejects(() => client.send('Page.enable'), /已关闭/u);
});

test('BrowserSession：找不到浏览器时给出 CHROME_PATH 提示（searched 超过 8 条省略）', async () => {
  const lookup: ChromeLookup = {
    executable: null,
    searched: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
  };
  const session = new BrowserSession({ locate: () => lookup });
  await assert.rejects(() => session.screenshot({ url: 'data:text/html,x', width: 10, height: 10, fullPage: false, waitMs: 0 }), /CHROME_PATH/u);
});

test('BrowserSession：注入 CDP 连接走通截图链路（尺寸回退/标题/整页参数）', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(userDataDir);
  const listeners = new ListenerBag();
  const sends: { readonly method: string; readonly params: unknown }[] = [];
  let png: Uint8Array = new Uint8Array([1, 2, 3]);
  const client = {
    send: async (method: string, params: Record<string, unknown>) => {
      sends.push({ method, params });
      if (method === 'Network.enable') throw new Error('unsupported');
      if (method === 'Page.navigate') listeners.emit('Page.loadEventFired');
      if (method === 'Target.createTarget') return { targetId: 'target-1' };
      if (method === 'Target.attachToTarget') return { sessionId: 'session-1' };
      if (method === 'Page.captureScreenshot') return { data: Buffer.from(png).toString('base64') };
      if (method === 'Runtime.evaluate') {
        return { result: { value: String(params['expression']) === 'document.title' ? 'T' : 'data:final' } };
      }
      return {};
    },
    on: (method: string, listener: (...args: unknown[]) => void) => {
      listeners.add(method, listener);
      return () => listeners.remove(method, listener);
    },
    close: () => undefined,
  } as unknown as CdpClientType;
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(),
    connectCdp: async () => client,
    timeoutMs: 10,
    launchTimeoutMs: 10,
    userDataDir,
  });
  const result = await session.screenshot({
    url: 'data:text/html,x',
    width: 640,
    height: 480,
    fullPage: true,
    waitMs: 0,
  });
  assert.equal(result.width, 640, '非图片字节 ⇒ 尺寸回退到请求值');
  assert.equal(result.height, 480);
  assert.equal(result.title, 'T');
  assert.equal(result.finalUrl, 'data:final');
  listeners.emit('Runtime.consoleAPICalled', { type: 'warn', args: [{ value: 'example' }] });
  listeners.emit('Network.loadingFailed', { errorText: 'offline' });
  listeners.emit('Network.responseReceived', { response: { status: 503, url: 'https://example.test' } });
  assert.match((await session.act({ kind: 'console' })).output, /example/);
  const network = await session.act({ kind: 'network' });
  assert.match(network.output, /offline/);
  assert.match(network.output, /503/);
  const enable = vi.spyOn(client, 'send').mockRejectedValueOnce(new Error('Page domain unavailable'));
  const navigation = await session.act({ kind: 'goto', url: 'data:text/html,x' });
  assert.equal(navigation.ok, true);
  assert.equal(enable.mock.calls[0]?.[0], 'Page.enable');
  enable.mockRestore();
  assert.ok(sends.some((entry) => entry.method === 'Page.captureScreenshot' && (entry.params as { captureBeyondViewport?: boolean }).captureBeyondViewport === true));

  png = PngEncoder.encode({ rgba: new Uint8Array([1, 2, 3, 255]), width: 1, height: 1 });
  const probed = await session.screenshot({ url: 'data:text/html,x', width: 10, height: 10, fullPage: false, waitMs: 0 });
  assert.equal(probed.width, 1, '真 PNG ⇒ 采用探测尺寸');
  await session.close();
});

test('BrowserSession：页面求值返回非字符串时地址/标题回落空串', async () => {
  const listeners = new ListenerBag();
  const client = {
    send: async (method: string) => {
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      if (method === 'Page.navigate') listeners.emit('Page.loadEventFired');
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Runtime.evaluate') return { result: { value: 42 } };
      return {};
    },
    on: (method: string, listener: (...args: unknown[]) => void) => {
      listeners.add(method, listener);
      return () => listeners.remove(method, listener);
    },
    close: () => undefined,
  } as unknown as CdpClientType;
  const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(userDataDir);
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(),
    connectCdp: async () => client,
    userDataDir,
  });
  const result = await session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 });
  assert.equal(result.finalUrl, '');
  assert.equal(result.title, '');
});

test('BrowserSession：关闭期 Page.close 失败不阻断，kill/清理照常', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(userDataDir);
  const killed: string[] = [];
  let closed = 0;
  const listeners = new ListenerBag();
  const client = {
    send: async (method: string) => {
      if (method === 'Page.close') throw new Error('页面已消失');
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      if (method === 'Page.navigate') listeners.emit('Page.loadEventFired');
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Runtime.evaluate') return { result: { value: 'x' } };
      return {};
    },
    on: (method: string, listener: (...args: unknown[]) => void) => {
      listeners.add(method, listener);
      return () => listeners.remove(method, listener);
    },
    close: () => {
      closed += 1;
    },
  } as unknown as CdpClientType;
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(() => {
      killed.push('kill');
    }),
    connectCdp: async () => client,
    userDataDir,
  });
  await session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 });
  await session.close();
  await session.close();
  assert.deepEqual(killed, ['kill']);
  assert.equal(closed, 1);
});

test('BrowserSession：缺省 ChromeProcess/CdpClient 装配（伪造 launch/connect，不真起浏览器）', async () => {
  const launchSpy = vi.spyOn(ChromeProcess.prototype, 'launch').mockRejectedValue(new Error('启动失败'));
  try {
    const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
    roots.push(userDataDir);
    const session = new BrowserSession({
      locate: () => ({ executable: '/fake/chrome', searched: [] }),
      userDataDir,
    });
    await assert.rejects(
      () => session.screenshot({ url: 'data:text/html,x', width: 1, height: 1, fullPage: false, waitMs: 0 }),
      /启动失败/u,
    );
  } finally {
    launchSpy.mockRestore();
  }

  const connectSpy = vi.spyOn(CdpClient.prototype, 'connect').mockResolvedValue(undefined);
  const sendSpy = vi.spyOn(CdpClient.prototype, 'send').mockRejectedValue(new Error('命令失败'));
  try {
    const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
    roots.push(userDataDir);
    const session = new BrowserSession({
      locate: () => ({ executable: '/fake/chrome', searched: [] }),
      createProcess: chromeOf(),
      userDataDir,
      timeoutMs: 5,
    });
    await assert.rejects(
      () => session.screenshot({ url: 'data:text/html,x', width: 1, height: 1, fullPage: false, waitMs: 0 }),
      /命令失败/u,
    );
  } finally {
    connectSpy.mockRestore();
    sendSpy.mockRestore();
  }

  const connectSpy2 = vi.spyOn(CdpClient.prototype, 'connect').mockResolvedValue(undefined);
  const sendSpy2 = vi.spyOn(CdpClient.prototype, 'send').mockRejectedValue(new Error('命令失败'));
  try {
    const userDataDir = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
    roots.push(userDataDir);
    const session = new BrowserSession({
      locate: () => ({ executable: '/fake/chrome', searched: [] }),
      createProcess: chromeOf(),
      userDataDir,
    });
    await assert.rejects(
      () => session.screenshot({ url: 'data:text/html,x', width: 1, height: 1, fullPage: false, waitMs: 0 }),
      /命令失败/u,
    );
  } finally {
    connectSpy2.mockRestore();
    sendSpy2.mockRestore();
  }
});

test('BrowserSession：未注入定位函数时走缺省 ChromeLocator.locate（spy 固定为未找到）', async () => {
  const locateSpy = vi.spyOn(chromeLocator, 'locate').mockReturnValue({ executable: null, searched: ['x'] });
  try {
    const session = new BrowserSession();
    await assert.rejects(
      () => session.screenshot({ url: 'data:text/html,x', width: 1, height: 1, fullPage: false, waitMs: 0 }),
      /CHROME_PATH/u,
    );
    assert.equal(locateSpy.mock.calls.length, 1);
  } finally {
    locateSpy.mockRestore();
  }
});

test('BrowserSession：无法定位浏览器且候选 ≤ 8 条时完整列出', async () => {
  const session = new BrowserSession({ locate: () => ({ executable: null, searched: ['x', 'y'] }) });
  await assert.rejects(
    () => session.screenshot({ url: 'data:text/html,x', width: 1, height: 1, fullPage: false, waitMs: 0 }),
    /x \/ y/u,
  );
});

test('BrowserSession：关闭时用户数据目录删除失败只吞掉（best-effort）', async () => {
  const listeners = new ListenerBag();
  const client = {
    send: async (method: string) => {
      if (method === 'Target.createTarget') return { targetId: 't' };
      if (method === 'Target.attachToTarget') return { sessionId: 's' };
      if (method === 'Page.navigate') listeners.emit('Page.loadEventFired');
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Runtime.evaluate') return { result: { value: 'x' } };
      return {};
    },
    on: (method: string, listener: (...args: unknown[]) => void) => {
      listeners.add(method, listener);
      return () => listeners.remove(method, listener);
    },
    close: () => undefined,
  } as unknown as CdpClientType;
  let owned: string | undefined;
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: options => {
      owned = options.userDataDir;
      return chromeOf()();
    },
    connectCdp: async () => client,
  });
  await session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 });
  assert.ok(owned !== undefined);
  // Windows 上占用目录内文件可使 rm 失败（打开句柄未共享删除）⇒ 走上限兜底 catch。
  const fd = openSync(join(owned, 'locked.txt'), 'w');
  writeFileSync(join(owned, 'locked.txt'), 'x');
  try {
    await session.close();
  } finally {
    closeSync(fd);
    rmSync(owned, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('BrowserSession：创建目标失败时释放进程，不继续连接页面', async () => {
  const kill = vi.fn();
  const client = new CdpClient();
  const send = vi.spyOn(client, 'send').mockResolvedValue({});
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(kill),
    connectCdp: async () => client,
  });
  await assert.rejects(
    session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 }),
    /未返回 targetId/u,
  );
  assert.deepEqual(send.mock.calls.map(([method]) => method), ['Target.createTarget']);
  assert.equal(kill.mock.calls.length, 1);
});

test('BrowserSession：页面初始化中关闭，晚到的截图不得访问已释放的客户端', async () => {
  const kill = vi.fn();
  const client = new CdpClient();
  const ready = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const send = vi.spyOn(client, 'send').mockImplementation(async (method) => {
    if (method === 'Target.createTarget') return { targetId: 't' };
    if (method === 'Target.attachToTarget') return { sessionId: 's' };
    if (method === 'Runtime.enable') {
      ready.resolve();
      await resume.promise;
    }
    return {};
  });
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(kill),
    connectCdp: async () => client,
  });
  const pending = session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 });
  await ready.promise;
  await session.close();
  resume.resolve();
  await assert.rejects(pending, /浏览器会话尚未建立/u);
  assert.equal(send.mock.calls.some(([method]) => method === 'Page.captureScreenshot'), false);
  assert.equal(kill.mock.calls.length, 1);
});

test('BrowserSession：未取得页面会话时终止启动，拒绝截图并释放进程', async () => {
  const kill = vi.fn();
  const client = new CdpClient();
  const send = vi.spyOn(client, 'send').mockResolvedValueOnce({ targetId: 't' }).mockResolvedValueOnce({});
  const session = new BrowserSession({
    locate: () => ({ executable: '/fake/chrome', searched: [] }),
    createProcess: chromeOf(kill),
    connectCdp: async () => client,
  });
  await assert.rejects(
    session.screenshot({ url: 'data:text/html,x', width: 5, height: 5, fullPage: false, waitMs: 0 }),
    /未返回 sessionId/u,
  );
  assert.deepEqual(send.mock.calls.map(([method]) => method), ['Target.createTarget', 'Target.attachToTarget']);
  assert.equal(kill.mock.calls.length, 1);
});
