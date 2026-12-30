/** 本地上游与内部装配夹具验证代理集成，公开契约扫描另由 contract 目录承担。 */
import { TrustedCommandSandbox } from '../fixtures/trustedCommandSandbox.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { connect } from 'node:net';
import { EgressProxy, NetworkEgressGuard, SandboxCapabilityTable } from '../../src/sandbox.ts';
import { ShellChildEnv } from '../../src/kernel/adapters/tool/shell/shellChildEnv.ts';
import { AttestKernel, MemoryStorage, PassthroughSandbox } from '../../src/index.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { NetworkEgressOptions } from '../../src/contracts/ports/runtime/sandbox/networkEgressOptions.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('test-server-address');
  return address.port;
};
const proxyOf = async (options: NetworkEgressOptions): Promise<EgressProxy> => {
  const proxy = new EgressProxy(options); await proxy.start(); cleanup.push(() => proxy.stop()); return proxy;
};

describe('代理转发与证据', () => {
  it('HTTP 与 CONNECT 都在连接前拒绝解析到内网的域名', async () => {
    let lookups = 0;
    const records: Parameters<NonNullable<NetworkEgressOptions['onEgress']>>[0][] = [];
    const proxy = await proxyOf({ allowedHosts: ['dns-denied.invalid'], lookup: async () => { lookups += 1; return ['127.0.0.1']; }, onEgress: (record) => { records.push(record); } });
    const replies = await Promise.all(['GET http://dns-denied.invalid/ HTTP/1.1\r\nHost: dns-denied.invalid\r\nConnection: close\r\n\r\n', 'CONNECT dns-denied.invalid:443 HTTP/1.1\r\nHost: dns-denied.invalid\r\n\r\n'].map((payload) => new Promise<string>((resolve, reject) => {
      const socket = connect(proxy.port, '127.0.0.1'); let response = '';
      socket.once('connect', () => socket.write(payload.replace('\r\n', `\r\nProxy-Authorization: Basic ${Buffer.from(`attestkern:${proxy.token}`).toString('base64')}\r\n`))); socket.on('data', (data: Buffer) => { response += data.toString(); });
      socket.once('end', () => resolve(response)); socket.once('error', reject);
    })));
    expect(lookups).toBe(2); expect(replies.every((reply) => reply.includes('403'))).toBe(true);
    expect(records.map((record) => record.decision)).toEqual(['deny', 'deny']);
  });
  it('拒绝带凭证的 URL，HTTP 与 CONNECT 的拒绝记录都只保存主机', async () => {
    const records: Parameters<NonNullable<NetworkEgressOptions['onEgress']>>[0][] = [];
    const proxy = await proxyOf({ allowedHosts: ['example.com'], onEgress: (record) => { records.push(record); } });
    const replies = await Promise.all(['GET http://user:secret@example.com/x HTTP/1.1\r\nHost: user:secret@other.invalid\r\nConnection: close\r\n\r\n', 'CONNECT user:secret@example.com:443 HTTP/1.1\r\nHost: example.com\r\n\r\n'].map((payload) => new Promise<string>((resolve, reject) => {
      const socket = connect(proxy.port, '127.0.0.1'); let response = '';
      socket.once('connect', () => socket.write(payload.replace('\r\n', `\r\nProxy-Authorization: Basic ${Buffer.from(`attestkern:${proxy.token}`).toString('base64')}\r\n`))); socket.on('data', (data: Buffer) => { response += data.toString(); });
      socket.once('end', () => { socket.destroy(); resolve(response); }); socket.once('error', reject);
    })));
    expect(replies.every((reply) => reply.includes('403'))).toBe(true); expect(records).toHaveLength(2);
    expect(records.every((record) => record.host === 'example.com' && record.decision === 'deny')).toBe(true); expect(JSON.stringify(records)).not.toContain('secret');
  });
  it('真实装配后 shell 读取启动端口，代理凭证不进 shell，证据可经 AAT 导出', async () => {
    const cache = process.platform === 'win32' ? 'D:/CodexData/.codex/project-temp-cache/attestkern-kernel' : tmpdir(); mkdirSync(cache, { recursive: true });
    const root = mkdtempSync(join(cache, 'egress-root-')); cleanup.push(async () => rmSync(root, { recursive: true, force: true }));
    const server = createServer((req, res) => { res.statusCode = req.headers.authorization === 'Bearer proxy-only' ? 200 : 401; res.end('accepted'); }); const port = await listen(server);
    const storage = new MemoryStorage();
    const kernel = await KernelEnv.withSnapshot({ [ENV.home]: join(root, 'home'), [ENV.egressProxy]: '1' }, () => AttestKernel.create({ workspaceRoot: root, storage, model: { name: 'done', generate: async () => ({ text: 'done' }) }, minimumIsolation: TrustedCommandSandbox.policy, sandbox: new TrustedCommandSandbox(new PassthroughSandbox(), root), workbench: false, receipts: { issuerId: 'egress-test' }, config: { ssrfPolicy: { networkEgress: { allowedHosts: ['127.0.0.1'], blockPrivateRanges: false, injectCredentials: { '127.0.0.1': { authorization: 'Bearer proxy-only' } } } } } }));
    cleanup.push(() => kernel.close());
    expect(kernel.capabilities().egress).toBe('proxy');
    const result = await kernel.runtime.tools.execute({ id: 'shell-proxy', name: 'shell', arguments: { command: `curl --silent --fail --max-time 3 http://127.0.0.1:${port}/` } }, { sessionId: 'egress-shell', workspaceRoot: root });
    expect(result.ok).toBe(true); expect(result.output).toContain('accepted');
    await kernel.close();
    const sid = (await storage.listSessions()).find((id) => id.startsWith('egress-')); expect(sid).toBeDefined();
    const events = await storage.load(sid!); expect(events[0]?.type).toBe('effect'); expect(JSON.stringify(events)).not.toContain('proxy-only');
    const aat = await kernel.exportAat(sid!, join(root, 'aat')); expect(aat.records.some((record) => record.actionType === 'lifecycle')).toBe(true);
  });
  it('允许的 HTTP 正常转发，凭证只注入上游，记录双向字节数', async () => {
    let authorization: string | undefined;
    const server = createServer((req, res) => { authorization = req.headers.authorization; req.resume(); req.once('end', () => res.end('accepted')); });
    const port = await listen(server);
    const records: Parameters<NonNullable<NetworkEgressOptions['onEgress']>>[0][] = [];
    const proxy = await proxyOf({ allowedHosts: ['pinned-http.invalid'], allowedPorts: [port], lookup: async () => ['127.0.0.1'], blockPrivateRanges: false, injectCredentials: { 'pinned-http.invalid': { authorization: 'Bearer proxy-only' } }, onEgress: (record) => { records.push(record); } });
    const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: proxy.port, path: `http://pinned-http.invalid:${port}/target`, method: 'POST', headers: { 'content-length': 4, 'proxy-authorization': `Basic ${Buffer.from(`attestkern:${proxy.token}`).toString('base64')}` } }, (res) => {
        let body = ''; res.on('data', (data: Buffer) => { body += data.toString(); }); res.once('end', () => resolve({ status: res.statusCode, body }));
      }); req.once('error', reject); req.end('body');
    });
    expect(result).toEqual({ status: 200, body: 'accepted' });
    expect(authorization).toBe('Bearer proxy-only');
    await proxy.stop();
    expect(records).toEqual([{ host: 'pinned-http.invalid', decision: 'allow', sentBytes: 4, receivedBytes: 8 }]);
    expect(JSON.stringify(ShellChildEnv.withEgressProxy({}, proxy.port))).not.toContain('proxy-only');
  });

  it('CONNECT 透明转发原始字节，关闭代理会断开隧道', async () => {
    const server = createServer((_req, res) => res.end('through-tunnel'));
    const port = await listen(server);
    const proxy = await proxyOf({ allowedHosts: ['pinned-tunnel.invalid'], allowedPorts: [port], lookup: async () => ['127.0.0.1'], blockPrivateRanges: false });
    const text = await new Promise<string>((resolve, reject) => {
      const socket = connect(proxy.port, '127.0.0.1'); let result = ''; let established = false;
      socket.once('connect', () => socket.write(`CONNECT pinned-tunnel.invalid:${port} HTTP/1.1\r\nProxy-Authorization: Basic ${Buffer.from(`attestkern:${proxy.token}`).toString('base64')}\r\nHost: pinned-tunnel.invalid:${port}\r\n\r\n`));
      socket.on('data', (data: Buffer) => {
        result += data.toString();
        if (!established) { established = true; socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n'); }
        if (result.includes('through-tunnel')) { socket.destroy(); resolve(result); }
      }); socket.once('error', reject); socket.setTimeout(2_000, () => { socket.destroy(); reject(new Error('tunnel-timeout')); });
    });
    expect(text).toContain('200 Connection Established'); expect(text).toContain('through-tunnel');
  });

  it('proxy 缺端口 fail-closed；能力档位直接可核对', () => {
    expect(() => new NetworkEgressGuard({ allowedHosts: [], mode: 'proxy' })).toThrow(/proxyPort/);
    expect(SandboxCapabilityTable.egress()).toBe('none');
    expect(SandboxCapabilityTable.egress({ mode: 'blocked' })).toBe('blocked');
    expect(SandboxCapabilityTable.egress({ mode: 'proxy', proxyPort: 1234 })).toBe('proxy');
    expect(() => new NetworkEgressGuard({ allowedHosts: ['example.com'], mode: 'blocked' }).assertAllowed('http://example.com')).toThrow();
  });
});
