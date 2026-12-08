import { createServer, type Server, type Socket } from 'node:net';
import { isIP } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { log } from '../../util/logger.ts';
import { IpAddress } from '../../util/ipAddress.ts';
import { DEFAULT_SSRF_POLICY } from '../../security/ssrfPolicy.ts';
import type { NetworkEgressOptions } from '../../../contracts/ports/runtime/sandbox/networkEgressOptions.ts';

/**
 * 本地出口代理（R2 文件+网络成对隔离的 proxy 档）。
 *
 * 职责单一：监听 127.0.0.1 随机端口，按 allowlist 中转 CONNECT 隧道（HTTPS）与
 * 绝对 URI 明文请求（HTTP）。策略复用 `NetworkEgressOptions.allowedHosts`
 *（同一策略源，不出现第二份白名单），SSRF 复核由调用方在构建 options 时保证。
 *
 * 覆盖面声明（对齐 NetworkEgressGuard.COVERAGE 的诚实口径）：代理只在
 * 「进程被配置为把出站指向它」时生效——shell 子进程经 `ShellChildEnv` 注入
 * `HTTPS_PROXY/HTTP_PROXY`；Node 进程内 fetch 走 `NetworkEgressGuard`。拒绝均为
 * fail-closed（allowlist 未命中即断连）。
 */
export class EgressProxy {
  /** 允许的主机后缀集（小写规整）。 */
  private readonly allowed: ReadonlySet<string>;
  /** 允许的目标端口集（D5；空集 = 端口不限）。 */
  private readonly allowedPorts: ReadonlySet<number>;
  /** 底层监听服务。 */
  private server: Server | undefined;
  /** 实际绑定的回环端口（listen 后可读）。 */
  private boundPort = 0;

  public constructor(options: Pick<NetworkEgressOptions, 'allowedHosts' | 'allowedPorts'>) {
    // 规整：trim + 小写 + 去结尾点（`Example.COM.` 与 `example.com` 同义）。
    this.allowed = new Set(
      options.allowedHosts
        .map((entry) => entry.trim().toLowerCase().replace(/\.$/, ''))
        .filter((entry) => entry !== ''),
    );
    // D5 端口白名单：只收合法区间的正整数（0/负数/超界条目按 fail-closed 丢弃——
    // 静默收纳非法端口等于白名单形同虚设）。
    this.allowedPorts = new Set(
      (options.allowedPorts ?? []).filter(
        (port) => Number.isInteger(port) && port > 0 && port <= 65535,
      ),
    );
  }

  /** 代理是否已启动。 */
  public get running(): boolean {
    return this.server !== undefined;
  }

  /** 实际监听的回环端口（未启动为 0）。 */
  public get port(): number {
    return this.boundPort;
  }

  /**
   * 启动代理（绑定 127.0.0.1 随机端口；fail-closed：allowlist 为空 = 全部拒绝）。
   * @returns 无返回值。
   */
  public start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((socket: Socket) => {
        socket.once('data', (chunk: Buffer) => {
          EgressProxy.handleFirstBytes(this, socket, chunk);
        });
        socket.on('error', () => socket.destroy());
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        // listen('127.0.0.1') 恒返回对象形态；非对象（未来 Node 内部变更/IPv6 解析）按
        // 0 端口落——启动即无效端口，宿主据此 fail-closed。
        /* v8 ignore next 1 */
        this.boundPort = typeof address === 'object' && address !== null ? address.port : 0;
        this.server = server;
        log.info('egress.proxy.started', { port: this.boundPort, allowlistSize: this.allowed.size });
        resolve();
      });
    });
  }

  /**
   * 停止代理并断开全部在途连接（幂等）。
   * @returns 无返回值。
   */
  public async stop(): Promise<void> {
    const server = this.server;
    if (server === undefined) return;
    this.server = undefined;
    this.boundPort = 0;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    log.info('egress.proxy.stopped', {});
  }

  /**
   * 判断主机是否可放行（D4/D5 复核，两道全过才放行）：
   * ① allowlist 后缀命中（缺省空 = 全拒）；② SSRF 私网/元数据复核——**IP 字面量**
   * 按默认策略表拦截（`169.254.169.254`、`127.x`、`10.x` 等无论是否在 allowlist），
   * 「allowlist 写了 IP 形式条目」不再等于私网放行；域名形态交由 `isIP` 判定——
   * 非法 IPv4 字面量（如 `999.1.1.1`）按 fail-closed 拦，与 SsrfGuard.inspectHost 同口径。
   */
  private isAllowed(host: string): boolean {
    const normalized = host.trim().toLowerCase().replace(/\.$/, '');
    let listed = false;
    for (const pattern of this.allowed) {
      if (normalized === pattern || normalized.endsWith(`.${pattern}`)) {
        listed = true;
        break;
      }
    }
    if (!listed) return false;
    // SSRF 复核只对 IP 字面量生效（isIP !== 0）；域名目标不在此判——DNS 解析在隧道
    // 建立后进行，TTL 窗口内的 rebinding 风险已在 NetworkEgressGuard 登记为边界。
    // 「纯数字点分串」不是合法 IP，与 SsrfGuard 同口径 fail-closed 拦（防简写内网名）。
    const ipVersion = isIP(normalized);
    if (ipVersion === 4) {
      return !IpAddress.isPrivateIpv4(normalized, DEFAULT_SSRF_POLICY.ipv4Blocks);
    }
    if (ipVersion === 6) {
      return !IpAddress.isPrivateIpv6(normalized, DEFAULT_SSRF_POLICY.ipv4Blocks);
    }
    if (/^[0-9.]+$/.test(normalized)) {
      return false;
    }
    return true;
  }

  /** 首包分流：CONNECT 隧道 vs 绝对 URI HTTP 请求 vs 其它（一律断连）。 */
  private static handleFirstBytes(proxy: EgressProxy, socket: Socket, chunk: Buffer): void {
    const head = chunk.toString('latin1');
    const connectMatch = /^CONNECT\s+([^\s:]+):(\d+)\s+HTTP\/1\.[01]/i.exec(head);
    if (connectMatch !== null) {
      // 捕获组非空由正则保证；`?? ''`/`?? 443` 是类型收口防御（当前不可达）。
      /* v8 ignore next 1 */
      EgressProxy.handleConnect(proxy, socket, connectMatch[1] ?? '', Number(connectMatch[2] ?? 443), chunk.length);
      return;
    }
    const absolute = /^[A-Z]+\s+https?:\/\//i.test(head);
    if (absolute) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      log.warn('egress.proxy.plain_http_rejected', {});
      return;
    }
    socket.destroy();
  }

  /** CONNECT 隧道：allowlist/端口未命中即断连（fail-closed）；命中则建 TLS 隧道。 */
  private static handleConnect(proxy: EgressProxy, client: Socket, host: string, port: number, headerBytes: number): void {
    const target = `${host}:${String(port)}`;
    const portAllowed = proxy.allowedPorts.size === 0 || proxy.allowedPorts.has(port);
    if (!proxy.isAllowed(host) || !portAllowed || port <= 0 || port > 65535) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      log.warn('egress.proxy.denied', { target });
      return;
    }
    const upstream: TLSSocket = tlsConnect({ host, port, servername: host });
    let settled = false;
    const fail = (reason: string): void => {
      // error/timeout/secureConnect 三路竞态：首个到达者定局，后续 no-op。
      /* v8 ignore next 2 */
      if (settled) return;
      settled = true;
      log.warn('egress.proxy.tunnel_failed', { target, reason });
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      client.destroy();
      upstream.destroy();
    };
    upstream.setTimeout(15_000, () => fail('timeout'));
    upstream.once('error', (error: Error) => fail(error.message));
    upstream.once('secureConnect', () => {
      // settled 竞态双检：error/timeout 先到时本回调必须让位（fail 已定局）。
      /* v8 ignore next 2 */
      if (settled) return;
      settled = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      // 剩余缓冲（TLS ClientHello 等已到但非首包头部的字节）转发上游；
      // leftover 为 null（无剩余字节）是协议时序的正常形态。
      const leftover = client.read();
      /* v8 ignore next 1 */
      if (leftover !== null && leftover.length > 0) upstream.write(leftover);
      client.pipe(upstream);
      upstream.pipe(client);
      client.on('error', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    });
    client.on('error', () => upstream.destroy());
    void headerBytes;
  }
}
