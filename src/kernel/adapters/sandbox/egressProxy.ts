import { createServer, request, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { NetworkEgressOptions } from '../../../contracts/ports/runtime/sandbox/networkEgressOptions.ts';
import { NetworkEgressGuard } from './networkEgressGuard.ts';
import { EgressBlockedError } from './egressBlockedError.ts';
import { log } from '../../util/api/logging.ts';
import { builtinDefaults } from '../../util/api/defaults.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ConfigError } from '../../../contracts/errors/configError.ts';

/** 白名单出口代理：HTTP 中转与透明 CONNECT，凭证只在代理层注入。 */
export class EgressProxy {
  private server: Server | undefined;
  private readonly connections = new Set<Duplex>();
  private readonly guard: NetworkEgressGuard;
  private readonly options: NetworkEgressOptions;
  private boundPort = 0;
  private clientToken = '';
  private readonly idleTimeoutMs: number;

  /** @param options 出口策略与审计接收端。 */
  public constructor(options: NetworkEgressOptions) {
    // 监听端口和目标端口列表由代理使用。保留非空原表，避免全是越界整数时变成不限端口。
    const { allowedPorts, proxyPort, ...guardOptions } = options;
    if (allowedPorts !== undefined && !Shape.arrayOf(Shape.isInteger)(allowedPorts)) {
      throw new ConfigError('networkEgress.allowedPorts 必须是整数数组');
    }
    if (proxyPort !== undefined && !Shape.isInteger(proxyPort)) {
      throw new ConfigError('networkEgress.proxyPort 必须是整数');
    }
    this.options = options;
    this.guard = new NetworkEgressGuard({ ...guardOptions, mode: options.mode === 'blocked' ? 'blocked' : 'guard' });
    const defaults = builtinDefaults.json('egress-proxy');
    if (!Shape.objectOf({ idleTimeoutMs: Shape.isInteger })(defaults)) throw new ConfigError('出口代理默认超时非法');
    this.idleTimeoutMs = options.idleTimeoutMs ?? defaults.idleTimeoutMs;
  }

  /** 已绑定的回环端口；未启动为 0。 */
  public get port(): number { return this.boundPort; }
  /** 监听是否已启动。 */
  public get running(): boolean { return this.server !== undefined; }
  /** 当前启动周期的代理客户端令牌，停止后失效；不得写入审计。 */
  public get token(): string { return this.clientToken; }

  /** 启动代理；HTTP 解析由 Node 负责，支持分片请求头。 */
  public async start(): Promise<void> {
    this.clientToken = randomBytes(32).toString('hex');
    const server = createServer((req, res) => { void this.forward(req, res).catch(() => {
      this.audit('', 'error', { sentBytes: 0, receivedBytes: 0 });
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }); });
    server.on('connect', (req, client, head) => { void this.tunnel(req, client, head).catch(() => {
      this.audit('', 'error', { sentBytes: 0, receivedBytes: 0 });
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    }); });
    server.on('connection', (socket) => this.track(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.proxyPort ?? 0, '127.0.0.1', () => resolve());
    });
    this.server = server;
    const address = server.address();
    this.boundPort = typeof address === 'object' && address !== null ? address.port : 0;
  }

  /** 关闭监听及所有隧道，避免 close 永久等待活连接。 */
  public async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    this.server = undefined;
    this.boundPort = 0;
    this.clientToken = '';
    for (const connection of this.connections) connection.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private track(socket: Duplex): void {
    this.connections.add(socket);
    socket.once('close', () => this.connections.delete(socket));
    socket.on('error', () => socket.destroy());
  }

  private async admit(url: URL): Promise<string> {
    const addresses = await this.guard.resolveAllowed(url);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    const ports = this.options.allowedPorts ?? [];
    if (port < 1 || port > 65535 || (url.protocol !== 'http:' && url.protocol !== 'https:') || (ports.length > 0 && !ports.includes(port))) {
      throw new EgressBlockedError('出站协议或端口被拒绝', url.origin);
    }
    return addresses[0]!;
  }

  private audit(host: string, decision: 'allow' | 'deny' | 'error', bytes: { readonly sentBytes: number; readonly receivedBytes: number }): void {
    try { this.options.onEgress?.({ host, decision, ...bytes }); }
    catch { log.warn('egress.audit.failed', { host }); }
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.authenticated(req)) {
      this.audit('', 'deny', { sentBytes: 0, receivedBytes: 0 });
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="attestkern"', Connection: 'close' }).end();
      return;
    }
    let url: URL; let address: string; let host = '';
    try { url = new URL(req.url ?? ''); host = url.hostname; address = await this.admit(url); }
    catch {
      this.audit(host, 'deny', { sentBytes: 0, receivedBytes: 0 });
      res.writeHead(403).end();
      return;
    }
    if (req.destroyed || !this.running) return;
    const headers = { ...req.headers, ...this.options.injectCredentials?.[url.hostname] };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    headers.host = url.host;
    headers.connection = 'close';
    let sent = 0;
    let received = 0;
    let decision: 'allow' | 'error' = 'allow';
    const options = { method: req.method, headers, hostname: address, servername: url.hostname.replace(/^\[|\]$/gu, '') };
    const upstream = (url.protocol === 'https:' ? httpsRequest : request)(url, options, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.on('data', (data: Buffer) => { received += data.length; });
      response.pipe(res);
    });
    upstream.on('socket', (socket) => this.track(socket));
    upstream.setTimeout(this.idleTimeoutMs, () => { decision = 'error'; upstream.destroy(); if (res.headersSent) res.destroy(); });
    upstream.on('error', () => { decision = 'error'; if (!res.headersSent) res.writeHead(502); res.end(); });
    req.on('data', (data: Buffer) => { sent += data.length; });
    req.on('aborted', () => upstream.destroy());
    res.once('close', () => { upstream.destroy(); this.audit(url.hostname, decision, { sentBytes: sent, receivedBytes: received }); });
    req.pipe(upstream);
  }

  private async tunnel(req: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    if (!this.authenticated(req)) {
      this.audit('', 'deny', { sentBytes: 0, receivedBytes: 0 });
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="attestkern"\r\nConnection: close\r\n\r\n');
      return;
    }
    let url: URL; let address: string; let host = '';
    try {
      url = new URL(`https://${req.url ?? ''}`); host = url.hostname;
      address = await this.admit(url);
      if (this.options.injectCredentials?.[url.hostname] !== undefined) throw new EgressBlockedError('凭证目标需绝对 URI 通道', url.origin);
    } catch {
      this.audit(host, 'deny', { sentBytes: 0, receivedBytes: 0 });
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    if (client.destroyed || !this.running) return;
    const upstream = connect({ host: address, port: Number(url.port || 443) });
    this.track(upstream);
    let sent = head.length;
    let received = 0;
    let decision: 'allow' | 'error' = 'allow';
    upstream.setTimeout(this.idleTimeoutMs, () => { decision = 'error'; upstream.destroy(); client.destroy(); });
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    client.on('data', (data: Buffer) => { sent += data.length; });
    upstream.on('data', (data: Buffer) => { received += data.length; });
    upstream.on('error', () => { decision = 'error'; client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => { client.destroy(); this.audit(url.hostname, decision, { sentBytes: sent, receivedBytes: received }); });
  }

  private authenticated(req: IncomingMessage): boolean {
    const expected = Buffer.from(`Basic ${Buffer.from(`attestkern:${this.clientToken}`).toString('base64')}`);
    const actual = Buffer.from(req.headers['proxy-authorization'] ?? '');
    return this.clientToken !== '' && actual.length === expected.length && timingSafeEqual(actual, expected);
  }
}
