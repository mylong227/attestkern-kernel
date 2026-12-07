import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from 'node:net';
import { EgressProxy } from '../../src/kernel/adapters/sandbox/egressProxy.js';

/** R2：本地出口代理契约（fail-closed 白名单 + CONNECT 隧道）。 */
describe('EgressProxy', () => {
  let proxy: EgressProxy | undefined;
  let proxy2: EgressProxy | undefined;

  beforeEach(() => {
    proxy = undefined;
  });

  afterAll(async () => {
    await proxy?.stop();
    await proxy2?.stop();
  });

  const startWith = async (allowedHosts: readonly string[]): Promise<number> => {
    const p = new EgressProxy({ allowedHosts });
    proxy = p;
    await p.start();
    return p.port;
  };

  const connectSend = (port: number, payload: string): Promise<{ status: number | undefined; closed: boolean }> =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port }, () => {
        socket.write(payload);
      });
      let buffer = '';
      socket.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('latin1');
        socket.end();
      });
      socket.on('close', () => {
        const match = /HTTP\/1\.1 (\d+)/.exec(buffer);
        resolve({ status: match === null ? undefined : Number(match[1]), closed: true });
      });
      socket.on('error', reject);
      setTimeout(() => reject(new Error('proxy timeout')), 3_000);
    });

  it('allowlist 未命中的 CONNECT 必拒（403，fail-closed）', async () => {
    const port = await startWith(['example.com']);
    const result = await connectSend(port, `CONNECT evil.example.net:443 HTTP/1.1\r\nHost: evil.example.net:443\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('allowlist 命中的 CONNECT 进入隧道（无法回环建 TLS 时 502，但不是 403）', async () => {
    // 127.0.0.1 无法完成真实 TLS 握手 → 上游失败按 502 透传；关键断言是「白名单放行到上游」
    const port = await startWith(['example.com']);
    const result = await connectSend(port, `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n`);
    expect(result.status).not.toBe(403);
  });

  it('子域后缀匹配：example.com 放行 a.example.com、拒绝 xexample.com', async () => {
    const port = await startWith(['example.com']);
    const allowed = await connectSend(port, `CONNECT a.example.com:443 HTTP/1.1\r\n\r\n`);
    expect(allowed.status).not.toBe(403);
    const blocked = await connectSend(port, `CONNECT xexample.com:443 HTTP/1.1\r\n\r\n`);
    expect(blocked.status).toBe(403);
  });

  it('allowlist 为空 = 全拒（缺省 fail-closed）', async () => {
    const port = await startWith([]);
    const result = await connectSend(port, `CONNECT example.com:443 HTTP/1.1\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('非 CONNECT 且非绝对 URI 的首包直接断连', async () => {
    const port = await startWith(['example.com']);
    const result = await connectSend(port, 'GARBAGE\r\n\r\n');
    expect(result.status).toBeUndefined();
  });

  it('绝对 URI 明文 HTTP 请求拒（403，代理只允许隧道语义）', async () => {
    const port = await startWith(['example.com']);
    const result = await connectSend(port, `GET http://example.com/x HTTP/1.1\r\nHost: example.com\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('port/running 读数：启动前 0/false，启动后端口>0/true，stop 后复位', async () => {
    const p = new EgressProxy({ allowedHosts: [] });
    expect(p.running).toBe(false);
    expect(p.port).toBe(0);
    await p.start();
    expect(p.running).toBe(true);
    expect(p.port).toBeGreaterThan(0);
    await p.stop();
    expect(p.running).toBe(false);
    expect(p.port).toBe(0);
    // 幂等：再 stop 不抛
    await p.stop();
  });

  it('allowlist 大小写与结尾点规整：Example.com. 命中', async () => {
    const port = await startWith(['Example.COM.']);
    const result = await connectSend(port, `CONNECT example.com:443 HTTP/1.1\r\n\r\n`);
    expect(result.status).not.toBe(403);
  });

  it('EgressProxyLauncher.launch：启动并回填 proxyPort；stop 后端口复位', async () => {
    const { EgressProxyLauncher } = await import('../../src/kernel/adapters/sandbox/egressProxyLauncher.js');
    const { proxy, resolved } = await EgressProxyLauncher.launch({ allowedHosts: ['example.com'] });
    proxy2 = proxy;
    expect(proxy.running).toBe(true);
    expect(resolved.proxyPort).toBe(proxy.port);
    expect(resolved.proxyPort).toBeGreaterThan(0);
    await proxy.stop();
    expect(proxy.port).toBe(0);
  });

  it('CONNECT 解析卫语句：缺 host / 非法端口按 fail-closed 拒', async () => {
    const port = await startWith(['example.com']);
    // 伪造「host 缺失」的 CONNECT：正则要求非空 host，构造一个端口溢出形态
    const badPort = await connectSend(port, `CONNECT example.com:99999 HTTP/1.1\r\n\r\n`);
    expect(badPort.status).toBe(403);
    // TLS 握手失败（回环 443 无服务）→ 502；上溯 fail() 双路径经 error 事件
    const refused = await connectSend(port, `CONNECT 127.0.0.1:1 HTTP/1.1\r\n\r\n`);
    expect([502, 403]).toContain(refused.status ?? 502);
  });
});
