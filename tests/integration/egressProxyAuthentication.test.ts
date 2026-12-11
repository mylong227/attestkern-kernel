import { afterEach, describe, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { EgressProxy, EgressProxyLauncher, NetworkEgressGuard } from '../../src/sandbox.ts';
import { ShellChildEnv } from '../../src/kernel/adapters/tool/shell/shellChildEnv.ts';
import type { NetworkEgressOptions } from '../../src/contracts/ports/runtime/sandbox/networkEgressOptions.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const proxyOf = async (options: NetworkEgressOptions): Promise<EgressProxy> => {
  const proxy = new EgressProxy(options); await proxy.start(); cleanup.push(() => proxy.stop()); return proxy;
};
const listen = async (server: Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  return (server.address() as { port: number }).port;
};
const authorization = (token: string): string => `Basic ${Buffer.from(`attestkern:${token}`).toString('base64')}`;
const send = async (proxy: EgressProxy, payload: string): Promise<string> => new Promise((resolve, reject) => {
  let result = ''; const socket = connect(proxy.port, '127.0.0.1', () => socket.write(payload));
  socket.on('data', (chunk: Buffer) => { result += chunk.toString(); });
  socket.once('close', () => resolve(result)); socket.once('error', reject);
  socket.setTimeout(3000, () => { socket.destroy(); reject(new Error('fixture-timeout')); });
});
const get = async (proxy: EgressProxy, port: number): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port: proxy.port, path: `http://fixture.invalid:${port}/`, headers: { 'proxy-authorization': authorization(proxy.token) } }, res => {
    let body = ''; res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
    res.once('end', () => resolve({ status: res.statusCode!, body })); res.once('error', reject);
  }); req.once('error', reject); req.end();
});

describe('代理客户端身份与空闲超时', () => {
  it('HTTP/CONNECT 缺失、错误及其他实例的令牌均在 DNS 前拒绝，不代发服务凭据', async () => {
    let lookups = 0;
    const records: unknown[] = [];
    const proxy = await proxyOf({ allowedHosts: ['fixture.invalid'], lookup: async () => { lookups += 1; return ['127.0.0.1']; }, injectCredentials: { 'fixture.invalid': { authorization: 'Bearer upstream-secret' } }, onEgress: record => records.push(record) });
    const other = await proxyOf({ allowedHosts: [] });
    for (const line of ['GET http://fixture.invalid/ HTTP/1.1', 'CONNECT fixture.invalid:443 HTTP/1.1']) {
      for (const token of [undefined, 'wrong', other.token]) {
        const header = token === undefined ? '' : `Proxy-Authorization: ${authorization(token)}\r\n`;
        expect(await send(proxy, `${line}\r\nHost: fixture.invalid\r\n${header}\r\n`)).toContain('407 Proxy Authentication Required');
      }
    }
    expect(lookups).toBe(0); expect(records).toHaveLength(6);
    expect(JSON.stringify(records)).not.toMatch(/upstream-secret|wrong/);
    expect(JSON.stringify(records)).not.toContain(proxy.token);
  });

  it('启动器传递令牌，重启更换令牌；获准环境携带标准代理身份', async () => {
    const { proxy, resolved } = await EgressProxyLauncher.launch({ allowedHosts: [] }); cleanup.push(() => proxy.stop());
    const first = proxy.token; expect(resolved.proxyToken).toBe(first);
    const env = ShellChildEnv.withEgressProxy({}, () => ({ port: proxy.port, token: proxy.token }));
    expect(new URL(env.HTTP_PROXY!).password).toBe(first); expect(env.NO_PROXY).toBe('');
    await proxy.stop(); expect(proxy.token).toBe(''); await proxy.start(); expect(proxy.token).not.toBe(first);
  });

  it('认证通过后剥离代理身份，上游仅收到服务凭据', async () => {
    let headers: Readonly<Record<string, unknown>> = {};
    const port = await listen(createServer((req, res) => { headers = req.headers; res.end('ok'); }));
    const proxy = await proxyOf({ allowedHosts: ['fixture.invalid'], blockPrivateRanges: false, lookup: async () => ['127.0.0.1'], injectCredentials: { 'fixture.invalid': { authorization: 'Bearer upstream-secret' } } });
    expect(await get(proxy, port)).toEqual({ status: 200, body: 'ok' });
    expect(headers.authorization).toBe('Bearer upstream-secret'); expect(headers['proxy-authorization']).toBeUndefined();
  });

  it('HTTP 超时返回 502；增大或禁用空闲超时允许延迟响应', async () => {
    const port = await listen(createServer((_req, res) => { setTimeout(() => res.end('delayed'), 300); }));
    for (const idleTimeoutMs of [60, 1500, 0]) {
      const proxy = await proxyOf({ allowedHosts: ['fixture.invalid'], blockPrivateRanges: false, lookup: async () => ['127.0.0.1'], idleTimeoutMs });
      expect(await get(proxy, port)).toEqual(idleTimeoutMs === 60 ? { status: 502, body: '' } : { status: 200, body: 'delayed' });
    }
  });

  it('CONNECT 无流量时使用相同配置超时关闭隧道', async () => {
    const port = await listen(createServer());
    const proxy = await proxyOf({ allowedHosts: ['fixture.invalid'], blockPrivateRanges: false, lookup: async () => ['127.0.0.1'], idleTimeoutMs: 60 });
    expect(await send(proxy, `CONNECT fixture.invalid:${port} HTTP/1.1\r\nProxy-Authorization: ${authorization(proxy.token)}\r\n\r\n`)).toContain('200 Connection Established');
  });

  it('已开始的流超时会断开下游；关闭空闲超时可以收完后续数据', async () => {
    const port = await listen(createServer((_req, res) => { res.write('first'); setTimeout(() => res.end('last'), 300); }));
    const options = { allowedHosts: ['fixture.invalid'], blockPrivateRanges: false, lookup: async () => ['127.0.0.1'] };
    await expect(get(await proxyOf({ ...options, idleTimeoutMs: 60 }), port)).rejects.toThrow();
    expect(await get(await proxyOf({ ...options, idleTimeoutMs: 0 }), port)).toEqual({ status: 200, body: 'firstlast' });
  });

  it('非法空闲超时及外部代理缺少令牌均拒绝配置', () => {
    for (const idleTimeoutMs of [-1, 1.5, Infinity, 2_147_483_648]) expect(() => new EgressProxy({ allowedHosts: [], idleTimeoutMs })).toThrow();
    expect(() => new NetworkEgressGuard({ allowedHosts: [], mode: 'proxy', proxyPort: 1234 })).toThrow(/proxyToken/);
  });
});

it('P2 OS 强制路由：受限令牌子进程环境白名单放行代理变量（Windows 原生链路贯通）', async () => {
  // defaults/child-process-environment.json 是 TS（KernelEnv.childProcess）与 Rust
  // （ChildEnvironment 经 PolicyBuild 编译期 include）共用的同一份白名单——
  // 代理变量必须同时进两侧行为：TS 侧 KernelEnv.childProcess 过滤后保留；
  // Rust 侧由 build.rs 的 rerun-if-changed 保证重编译，cargo 测试在 CI 验证。
  const { proxy } = await EgressProxyLauncher.launch({ allowedHosts: [] }); cleanup.push(() => proxy.stop());
  const injected = ShellChildEnv.withEgressProxy(ShellChildEnv.clean(), () => ({ port: proxy.port, token: proxy.token }));
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy']) {
    expect(injected[key], `注入 env 含 ${key}`).toBeDefined();
  }
  // 白名单过滤（模拟受限令牌链路 attestkern-cli 侧 ChildEnvironment 的判定）后代理变量存活：
  const whitelist: ReadonlySet<string> = new Set(
    JSON.parse(await import('node:fs/promises').then((fs) => fs.readFile(new URL('../../defaults/child-process-environment.json', import.meta.url), 'utf8'))) as readonly string[],
  );
  const filtered = Object.fromEntries(Object.entries(injected).filter(([name]) => whitelist.has(name.toUpperCase())));
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    expect(filtered[key], `白名单过滤后保留 ${key}`).toBe(injected[key]);
  }
  expect(filtered.HTTPS_PROXY).toContain(String(proxy.port));
});
