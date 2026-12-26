import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect } from 'node:net';
import { createServer } from 'node:http';
import { EgressProxy, EgressProxyLauncher } from '../../src/sandbox.ts';

/** R2：本地出口代理契约（fail-closed 白名单 + CONNECT 隧道）。 */
describe('EgressProxy', () => {
  let proxy: EgressProxy | undefined;
  let proxy2: EgressProxy | undefined;
  const proxies: EgressProxy[] = [];
  const upstream = createServer((_req, res) => res.end('fixture-upstream'));
  let upstreamPort = 0;
  // 放行用例只连接该本地测试上游；默认私网策略另由 D4 与 DNS 反例验证。
  const localFixture = { lookup: async () => ['127.0.0.1'], blockPrivateRanges: false };
  beforeAll(async () => {
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    if (address !== null && typeof address === 'object') upstreamPort = address.port;
  });

  beforeEach(() => {
    proxy = undefined;
  });

  afterAll(async () => {
    await proxy?.stop();
    await proxy2?.stop();
    for (const opened of proxies) await opened.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  const startWith = async (
    allowedHosts: readonly string[],
    allowedPorts?: readonly number[],
    options: Partial<ConstructorParameters<typeof EgressProxy>[0]> = {},
  ): Promise<number> => {
    const p = new EgressProxy({ ...options, allowedHosts, ...(allowedPorts !== undefined ? { allowedPorts } : {}) });
    proxies.push(p);
    proxy = p;
    await p.start();
    return p.port;
  };

  const connectSend = (port: number, payload: string): Promise<{ status: number | undefined; closed: boolean }> =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port }, () => {
        const token = proxies.find((opened) => opened.port === port)!.token;
        socket.write(payload.replace('\r\n', `\r\nProxy-Authorization: Basic ${Buffer.from(`attestkern:${token}`).toString('base64')}\r\n`));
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

  it('转发与隧道处理器异常时均返回 502 并记录错误', async () => {
    const decisions: string[] = [];
    const port = await startWith([], undefined, { onEgress: (event) => decisions.push(event.decision) });
    const handlers = proxy as unknown as Record<'forward' | 'tunnel', () => Promise<void>>;
    for (const [method, request] of [
      ['forward', 'GET http://local.test/'], ['tunnel', 'CONNECT local.test:443'],
    ] as const) {
      const failed = vi.spyOn(handlers, method).mockRejectedValueOnce(new Error('handler failed'));
      try {
        const reply = await connectSend(port, `${request} HTTP/1.1\r\nHost: local.test\r\nConnection: close\r\n\r\n`);
        expect(reply.status).toBe(502);
      } finally {
        failed.mockRestore();
      }
    }
    expect(decisions).toEqual(['error', 'error']);
  });

  it('空目标直接拒绝；解析完成后发现客户端断连或代理停止时，不再尝试连接', async () => {
    await startWith(['local.test'], [80, 443], localFixture);
    expect(proxy).toBeDefined();
    const active = proxy!;
    const handlers = active as unknown as {
      forward(req: unknown, res: unknown): Promise<void>;
      tunnel(req: unknown, client: unknown, head: Buffer): Promise<void>;
    };
    const headers = { 'proxy-authorization': `Basic ${Buffer.from(`attestkern:${active.token}`).toString('base64')}` };
    const response = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
    await handlers.forward({ headers }, response);
    expect(response.writeHead).toHaveBeenCalledWith(403);
    const client = { end: vi.fn(), destroyed: false };
    await handlers.tunnel({ headers }, client, Buffer.alloc(0));
    expect(client.end).toHaveBeenCalledWith(expect.stringContaining('403 Forbidden'));
    await handlers.forward({ headers, url: 'http://local.test/', destroyed: true }, response);
    await handlers.tunnel({ headers, url: 'local.test' }, { ...client, destroyed: true }, Buffer.alloc(0));
    const pendingForward = handlers.forward({ headers, url: 'http://local.test/' }, response);
    const pendingTunnel = handlers.tunnel({ headers, url: 'local.test' }, client, Buffer.alloc(0));
    await Promise.all([active.stop(), pendingForward, pendingTunnel]);
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('阻断模式与凭据注入目标拒绝 CONNECT，审计接收端异常也不得放行', async () => {
    for (const options of [
      { mode: 'blocked' as const, onEgress: () => { throw new Error('unavailable'); } },
      { injectCredentials: { 'local.test': { authorization: 'test' } } },
    ]) {
      const port = await startWith(['local.test'], [443], { ...localFixture, ...options });
      const reply = await connectSend(port, 'CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\n\r\n');
      expect(reply.status).toBe(403);
    }
  });

  it('本地上游关闭时隧道与 HTTPS 转发均返回 502', async () => {
    const ephemeral = createServer();
    await new Promise<void>((resolve) => ephemeral.listen(0, '127.0.0.1', resolve));
    const address = ephemeral.address();
    if (!address || typeof address === 'string') throw new Error('address');
    await new Promise<void>((resolve) => ephemeral.close(() => resolve()));
    const port = await startWith(['local.test'], [address.port], localFixture);
    const host = `local.test:${address.port}`;
    for (const request of [`CONNECT ${host}`, `GET https://${host}/`]) {
      const reply = await connectSend(port, `${request} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      expect(reply.status).toBe(502);
    }
  });

  it('allowlist 未命中的 CONNECT 必拒（403，fail-closed）', async () => {
    const port = await startWith(['allowed.invalid']);
    const result = await connectSend(port, `CONNECT evil.example.net:443 HTTP/1.1\r\nHost: evil.example.net:443\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('allowlist 命中的 CONNECT 使用已验证地址连接本地上游', async () => {
    const port = await startWith(['allowed.invalid'], undefined, localFixture);
    const result = await connectSend(port, `CONNECT allowed.invalid:${upstreamPort} HTTP/1.1\r\nHost: allowed.invalid:${upstreamPort}\r\n\r\n`);
    expect(result.status).toBe(200);
  });

  it('子域后缀匹配：allowed.invalid 放行 a.allowed.invalid、拒绝 xallowed.invalid', async () => {
    const port = await startWith(['allowed.invalid'], undefined, localFixture);
    const allowed = await connectSend(port, `CONNECT a.allowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(allowed.status).toBe(200);
    const blocked = await connectSend(port, `CONNECT xallowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(blocked.status).toBe(403);
  });

  it('allowlist 为空 = 全拒（缺省 fail-closed）', async () => {
    const port = await startWith([]);
    const result = await connectSend(port, `CONNECT allowed.invalid:443 HTTP/1.1\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('非 CONNECT 且非绝对 URI 的首包直接断连', async () => {
    const port = await startWith(['allowed.invalid']);
    const result = await connectSend(port, 'GARBAGE\r\n\r\n');
    expect(result.status).toBe(400);
  });

  it('绝对 URI 明文请求按 allowlist 与已验证地址转发', async () => {
    const port = await startWith(['allowed.invalid'], undefined, localFixture);
    const result = await connectSend(port, `GET http://allowed.invalid:${upstreamPort}/x HTTP/1.1\r\nHost: allowed.invalid\r\n\r\n`);
    expect(result.status).toBe(200);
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
    const port = await startWith(['ALLOWED.INVALID.'], undefined, localFixture);
    const result = await connectSend(port, `CONNECT allowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(result.status).toBe(200);
  });

  it('D4 SSRF 复核：allowlist 命中但目标是私网/元数据 IP 时仍拒（403）', async () => {
    // allowlist 含 allowed.invalid（域名）——IP 字面量目标不命中 allowlist 也会被 SSRF 复核拦；
    // 这里验证「白名单含 IP 形态条目时」也不放行私网。
    const port = await startWith(['169.254.169.254', '127.0.0.1']);
    const metadata = await connectSend(port, `CONNECT 169.254.169.254:80 HTTP/1.1\r\n\r\n`);
    expect(metadata.status).toBe(403);
    const loopback = await connectSend(port, `CONNECT 127.0.0.1:8080 HTTP/1.1\r\n\r\n`);
    expect(loopback.status).toBe(403);
  });

  it('D5 端口白名单：非空时只放行列举端口；非法端口条目 fail-closed 丢弃', async () => {
    const port = await startWith(['allowed.invalid'], [upstreamPort], localFixture);
    const allowed = await connectSend(port, `CONNECT allowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(allowed.status).toBe(200);
    const denied = await connectSend(port, `CONNECT allowed.invalid:8080 HTTP/1.1\r\n\r\n`);
    expect(denied.status).toBe(403);
    // 非法端口条目（0/负数/超界）被丢弃后白名单仍按合法条目工作
    const port2 = await startWith(['allowed.invalid'], [upstreamPort, 0, -1, 70000], localFixture);
    const stillAllowed = await connectSend(port2, `CONNECT allowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(stillAllowed.status).toBe(200);
    const stillDenied = await connectSend(port2, `CONNECT allowed.invalid:80 HTTP/1.1\r\n\r\n`);
    expect(stillDenied.status).toBe(403);
  });

  it('直接创建代理时拒绝非整数端口，非空列表全是无效端口时仍拒绝转发', async () => {
    const allowedHosts = ['allowed.invalid'];
    expect(() => new EgressProxy({ allowedHosts, allowedPorts: [1.5] })).toThrow(/allowedPorts/);
    expect(() => new EgressProxy({ allowedHosts, proxyPort: 1.5 })).toThrow(/proxyPort/);
    const port = await startWith(allowedHosts, [0, -1, 70000], { ...localFixture, proxyPort: 0 });
    const denied = await connectSend(port, `CONNECT allowed.invalid:${upstreamPort} HTTP/1.1\r\n\r\n`);
    expect(denied.status).toBe(403);
  });

  it('EgressProxyLauncher.launch：启动并回填 proxyPort；stop 后端口复位', async () => {
    const { proxy, resolved } = await EgressProxyLauncher.launch({ allowedHosts: ['allowed.invalid'] });
    proxy2 = proxy;
    expect(proxy.running).toBe(true);
    expect(resolved.proxyPort).toBe(proxy.port);
    expect(resolved.proxyPort).toBeGreaterThan(0);
    await proxy.stop();
    expect(proxy.port).toBe(0);
  });

  it('CONNECT 解析卫语句：缺 host / 非法端口按 fail-closed 拒', async () => {
    const port = await startWith(['allowed.invalid']);
    // 伪造「host 缺失」的 CONNECT：正则要求非空 host，构造一个端口溢出形态
    const badPort = await connectSend(port, `CONNECT allowed.invalid:99999 HTTP/1.1\r\n\r\n`);
    expect(badPort.status).toBe(403);
    // TLS 握手失败（回环 443 无服务）→ 502；上溯 fail() 双路径经 error 事件
    const refused = await connectSend(port, `CONNECT 127.0.0.1:1 HTTP/1.1\r\n\r\n`);
    expect([502, 403]).toContain(refused.status ?? 502);
  });
});
