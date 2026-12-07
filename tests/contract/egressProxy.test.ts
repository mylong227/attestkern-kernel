import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { connect } from 'node:net';
import { EgressProxy } from '../../src/kernel/adapters/sandbox/egressProxy.js';

/** R2：本地出口代理契约（fail-closed 白名单 + CONNECT 隧道）。 */
describe('EgressProxy', () => {
  let proxy: EgressProxy | undefined;

  beforeEach(() => {
    proxy = undefined;
  });

  afterAll(async () => {
    await proxy?.stop();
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
});
