import { createServer } from 'node:net';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * Fetch 规范「坏端口」集合（undici/浏览器一致拒绝）。
 *
 * 为什么内核要知道这张表：本地回环服务（工作台 / MCP HTTP / AG-UI / OAuth 回调）
 * 常以 `port: 0` 让系统分配端口；Windows 的动态端口范围实测为 1024–60000，**可能落到
 * 6000/5060/6665 等 Fetch 黑名单端口**。服务本身能起来，但浏览器或 Node `fetch`
 * 客户端会直接抛 `bad port`——表现为「演示页偶发连不上」或 CI 假红（2026-11-15 实测
 * 连续两次命中，逼出本类）。
 */
const BLOCKED_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179,
  389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601,
  636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6679, 6697, 10080,
]);

/**
 * 回环临时端口分配：只返回 **Fetch 可连接** 的端口。
 *
 * 纯静态类。`acquire()` 先绑定 `port: 0` 探测系统分配的端口，命中坏端口就重试；
 * 返回后调用方以**显式端口**监听（绑定-关闭-再绑定之间理论上有 TOCTOU 窗口，但概率
 * 远低于「命中坏端口」本身；监听失败仍按原有 fail-closed 路径报错）。
 */
export class SafePort {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 该端口是否被 Fetch 规范禁止（undici 会直接抛 `bad port`）。
   * @param port 端口号。
   * @returns 禁止时为 true。
   */
  public static isBlocked(port: number): boolean {
    if (port >= 6665 && port <= 6669) return true;
    return BLOCKED_PORTS.has(port);
  }

  /**
   * 取得一个 Fetch 可连接的回环临时端口。
   * @param host 绑定地址（与后续真实监听保持一致，如 `127.0.0.1` / `0.0.0.0`）。
   * @returns 端口号（>0 且不在坏端口表）。
   * @throws Error 连续 32 次都拿到坏端口（`SAFE_PORT_UNAVAILABLE`）。
   */
  public static async acquire(host: string): Promise<number> {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const port = await SafePort.probe(host);
      if (port > 0 && !SafePort.isBlocked(port)) return port;
    }
    throw new AttestError(ErrorCode.NOT_READY, 'SAFE_PORT_UNAVAILABLE');
  }

  /**
   * 绑定 `port: 0` 探一个端口后立即释放。
   * @param host 绑定地址。
   * @returns 系统分配的端口（拿不到时为 0）。
   */
  private static probe(host: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const probe = createServer();
      const onError = (error: unknown): void => {
        probe.off('error', onError);
        reject(error);
      };
      probe.once('error', onError);
      probe.listen(0, host, () => {
        probe.off('error', onError);
        const address = probe.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;
        probe.close(() => {
          resolve(port);
        });
      });
    });
  }
}
