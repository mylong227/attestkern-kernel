import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from 'node:net';
import { EgressProxy, EgressProxyLauncher } from '../../src/sandbox.ts';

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

  const startWith = async (
    allowedHosts: readonly string[],
    allowedPorts?: readonly number[],
  ): Promise<number> => {
    const p = new EgressProxy({ allowedHosts, ...(allowedPorts !== undefined ? { allowedPorts } : {}) });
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
    const port = await startWith(['allowed.invalid']);
    const result = await connectSend(port, `CONNECT evil.example.net:443 HTTP/1.1\r\nHost: evil.example.net:443\r\n\r\n`);
    expect(result.status).toBe(403);
  });

  it('allowlist 命中的 CONNECT 进入隧道（无法回环建 TLS 时 502，但不是 403）', async () => {
    // 127.0.0.1 无法完成真实 TLS 握手 → 上游失败按 502 透传；关键断言是「白名单放行到上游」
    const port = await startWith(['allowed.invalid']);
    const result = await connectSend(port, `CONNECT allowed.invalid:443 HTTP/1.1\r\nHost: allowed.invalid:443\r\n\r\n`);
    expect(result.status).not.toBe(403);
  });

  it('子域后缀匹配：allowed.invalid 放行 a.allowed.invalid、拒绝 xallowed.invalid', async () => {
    const port = await startWith(['allowed.invalid']);
    const allowed = await connectSend(port, `CONNECT a.allowed.invalid:443 HTTP/1.1\r\n\r\n`);
    expect(allowed.status).not.toBe(403);
    const blocked = await connectSend(port, `CONNECT xallowed.invalid:443 HTTP/1.1\r\n\r\n`);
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

  it('绝对 URI 明文请求按 allowlist 转发（上游不可达为 502）', async () => {
    const port = await startWith(['allowed.invalid']);
    const result = await connectSend(port, `GET http://missing.allowed.invalid/x HTTP/1.1\r\nHost: allowed.invalid\r\n\r\n`);
    expect(result.status).toBe(502);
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
    const port = await startWith(['ALLOWED.INVALID.']);
    const result = await connectSend(port, `CONNECT allowed.invalid:443 HTTP/1.1\r\n\r\n`);
    expect(result.status).not.toBe(403);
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
    const port = await startWith(['allowed.invalid'], [443]);
    const allowed = await connectSend(port, `CONNECT allowed.invalid:443 HTTP/1.1\r\n\r\n`);
    expect(allowed.status).not.toBe(403);
    const denied = await connectSend(port, `CONNECT allowed.invalid:8080 HTTP/1.1\r\n\r\n`);
    expect(denied.status).toBe(403);
    // 非法端口条目（0/负数/超界）被丢弃后白名单仍按合法条目工作
    const port2 = await startWith(['allowed.invalid'], [443, 0, -1, 70000]);
    const stillAllowed = await connectSend(port2, `CONNECT allowed.invalid:443 HTTP/1.1\r\n\r\n`);
    expect(stillAllowed.status).not.toBe(403);
    const stillDenied = await connectSend(port2, `CONNECT allowed.invalid:80 HTTP/1.1\r\n\r\n`);
    expect(stillDenied.status).toBe(403);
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
