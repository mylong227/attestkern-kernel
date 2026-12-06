/**
 * 手写 MCP 连接器 + 协议协商器覆盖率补测（wave2 / browser-mcp）。
 *
 * `mcpStdioTransport.launch` 与两个客户端栈的 `initialize` 都被替身接管：
 * 不 spawn 子进程、不写管道。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { McpConnector } from '../../../../src/protocols/mcp/mcpConnector.ts';
import { mcpStdioTransport } from '../../../../src/protocols/mcp/mcpStdioTransport.ts';
import { McpClient } from '../../../../src/protocols/mcp/mcpClient.ts';
import { McpStatelessClient } from '../../../../src/protocols/mcp/mcpStatelessClient.ts';
import { McpProtocolNegotiator } from '../../../../src/protocols/mcp/mcpProtocolNegotiator.ts';
import type { McpInitializeResult } from '../../../../src/contracts/ports/mcp/mcpProtocolTypes.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  reject: (error: unknown) => void;
  resolve: (value: T) => void;
}

const deferredOf = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => undefined);
  return { promise, reject, resolve };
};

const INFO: McpInitializeResult = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'stub', version: '1.0.0' },
};

class FakeHandle {
  public closes = 0;
  public readonly transport = {
    send: (): void => undefined,
    onMessage: (): void => undefined,
    setOnAllClientsGone: (): void => undefined,
  };
  public readonly failureDeferred = deferredOf<never>();
  public readonly listeners: (() => void)[] = [];
  public readonly failure = this.failureDeferred.promise;

  public close(): void {
    this.closes += 1;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const stubLaunch = (handle: FakeHandle) =>
  vi.spyOn(mcpStdioTransport, 'launch').mockReturnValue(
    handle as unknown as ReturnType<typeof mcpStdioTransport.launch>,
  );

test('isAllowed：未配置 = 放行；逗号白名单精确匹配；空项忽略', () => {
  assert.equal(McpConnector.isAllowed('a', {}), true);
  assert.equal(McpConnector.isAllowed('a', { OMNI_MCP_ALLOWLIST: '   ' }), true);
  assert.equal(McpConnector.isAllowed('a', { OMNI_MCP_ALLOWLIST: 'a, b ,,c' }), true);
  assert.equal(McpConnector.isAllowed('b', { OMNI_MCP_ALLOWLIST: 'a, b ,,c' }), true);
  assert.equal(McpConnector.isAllowed('z', { OMNI_MCP_ALLOWLIST: 'a,b' }), false);
});

test('connect：白名单拒绝 / 远端 url 拒绝 / 缺 command 拒绝', async () => {
  const launch = vi.spyOn(mcpStdioTransport, 'launch');
  const connector = new McpConnector();
  vi.stubEnv('OMNI_MCP_ALLOWLIST', 'allowed');
  await assert.rejects(connector.connect({ name: 'other', command: 'node' }), /白名单/u);
  vi.unstubAllEnvs();

  await assert.rejects(
    connector.connect({ name: 'remote', url: 'https://example.test/mcp' }),
    /只支持本地 stdio/u,
  );
  await assert.rejects(connector.connect({ name: 'empty' }), /既无 command 也无 url/u);
  assert.equal(launch.mock.calls.length, 0);
});

test('connect：auto 首试 stateless-v2 成功，并透传启动参数', async () => {
  const handle = new FakeHandle();
  const launch = stubLaunch(handle);
  const statelessInit = vi
    .spyOn(McpStatelessClient.prototype, 'initialize')
    .mockResolvedValue(INFO);
  const connector = new McpConnector();
  const connection = await connector.connect(
    {
      name: 'local',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 'x' },
      cwd: '/tmp/mcp',
    },
    2_000,
  );

  assert.equal(connection.info.protocolVersion, '2025-06-18');
  assert.deepEqual(launch.mock.calls[0]?.[0], {
    command: 'node',
    args: ['server.js'],
    env: { TOKEN: 'x' },
    cwd: '/tmp/mcp',
    timeoutMs: 2_000,
  });
  assert.equal(statelessInit.mock.calls.length, 1);

  const closeClient = vi.spyOn(McpStatelessClient.prototype, 'close');
  connection.close();
  assert.equal(closeClient.mock.calls.length, 1);
  assert.equal(handle.closes, 1);
});

test('connect：auto 首试失败回退 legacy，并关闭 v2 客户端', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  vi.spyOn(McpStatelessClient.prototype, 'initialize').mockRejectedValue(
    new Error('discover-unsupported'),
  );
  const statelessClose = vi.spyOn(McpStatelessClient.prototype, 'close').mockImplementation(() => undefined);
  const legacyInit = vi.spyOn(McpClient.prototype, 'initialize').mockResolvedValue(INFO);

  const connection = await new McpConnector().connect({ name: 'legacy', command: 'node' });
  assert.equal(connection.info.serverInfo.name, 'stub');
  assert.equal(statelessClose.mock.calls.length, 1);
  assert.equal(legacyInit.mock.calls.length, 1);

  connection.close();
  assert.equal(handle.closes, 1);
});

test('connect：auto 首试以非 Error 值失败时日志仍可读并回退', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  vi.spyOn(McpStatelessClient.prototype, 'initialize').mockRejectedValue('raw-failure');
  vi.spyOn(McpStatelessClient.prototype, 'close').mockImplementation(() => undefined);
  vi.spyOn(McpClient.prototype, 'initialize').mockResolvedValue(INFO);

  const connection = await new McpConnector().connect({ name: 'raw', command: 'node' });
  assert.equal(connection.info.serverInfo.name, 'stub');
  connection.close();
});

test('connect：握手彻底失败时关闭传输并抛出', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  const failure = new Error('all-stacks-failed');
  vi.spyOn(McpStatelessClient.prototype, 'initialize').mockRejectedValue(failure);
  vi.spyOn(McpClient.prototype, 'initialize').mockRejectedValue(failure);

  await assert.rejects(
    new McpConnector().connect({ name: 'bad', command: 'node' }),
    (error: unknown) => {
      assert.equal(error, failure);
      return true;
    },
  );
  assert.equal(handle.closes, 1);
});

test('connect：显式 stateless-v2 / legacy 不经过 auto 回退', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  const statelessInit = vi
    .spyOn(McpStatelessClient.prototype, 'initialize')
    .mockResolvedValue(INFO);
  const legacyInit = vi.spyOn(McpClient.prototype, 'initialize').mockResolvedValue(INFO);

  vi.stubEnv('OMNI_MCP_PROTOCOL', '2026-07-28');
  const v2 = await new McpConnector().connect({ name: 'v2', command: 'node' });
  assert.equal(v2.info.protocolVersion, '2025-06-18');
  assert.equal(statelessInit.mock.calls.length, 1);
  assert.equal(legacyInit.mock.calls.length, 0);

  vi.stubEnv('OMNI_MCP_PROTOCOL', 'legacy');
  const legacy = await new McpConnector().connect({ name: 'legacy', command: 'node' });
  assert.equal(legacy.info.serverInfo.version, '1.0.0');
  assert.equal(legacyInit.mock.calls.length, 1);
});

test('connect：onExit 在传输失败时通知监听者', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  vi.spyOn(McpStatelessClient.prototype, 'initialize').mockResolvedValue(INFO);
  const connection = await new McpConnector().connect({ name: 'watch', command: 'node' });

  const seen: string[] = [];
  connection.onExit?.(() => {
    seen.push('exit');
  });
  handle.failureDeferred.reject(new Error('child-exited'));
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(seen, ['exit']);
  connection.close();
});

test('connect：进程失败先于握手时按失败处理并关闭传输', async () => {
  const handle = new FakeHandle();
  stubLaunch(handle);
  vi.spyOn(McpStatelessClient.prototype, 'initialize').mockReturnValue(new Promise<never>(() => undefined));
  vi.spyOn(McpClient.prototype, 'initialize').mockReturnValue(new Promise<never>(() => undefined));

  const pending = new McpConnector().connect({ name: 'die', command: 'node' });
  handle.failureDeferred.reject(new Error('spawn-error'));
  await assert.rejects(pending, /spawn-error/u);
  assert.equal(handle.closes, 1);
});

test('协议协商：select 的环境取值与 supports 白名单', () => {
  assert.equal(McpProtocolNegotiator.select({} as NodeJS.ProcessEnv), 'auto');
  assert.equal(
    McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: '  ' } as NodeJS.ProcessEnv),
    'auto',
  );
  assert.equal(
    McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: 'auto' } as NodeJS.ProcessEnv),
    'auto',
  );
  assert.equal(
    McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: '2026-07-28' } as NodeJS.ProcessEnv),
    'stateless-v2',
  );
  assert.equal(
    McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: 'legacy' } as NodeJS.ProcessEnv),
    'legacy',
  );
  assert.equal(McpProtocolNegotiator.supports('2025-06-18'), true);
  assert.equal(McpProtocolNegotiator.supports('2026-07-28'), true);
  assert.equal(McpProtocolNegotiator.supports('1999-01-01'), false);
  assert.equal(McpProtocolNegotiator.V2, '2026-07-28');
});
