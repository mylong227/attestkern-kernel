/**
 * 回环主机名纯判定（阶段3步骤3.4-c3-f）。
 *
 * 从 `ServerAuthGuard` 抽出的纯算法（字符串归一 + 集合查询，零 I/O/env）。归 foundation 后
 * 协议层（`McpHttp` CORS 判定）与 kernel 鉴权守卫共享单一真源，避免协议层为一次回环判定
 * 直插 kernel 支撑面。identity/行为与抽取前逐字等价。
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', 'localhost']);

/** 回环主机名归一与判定（纯算法静态类）。 */
export class LoopbackHost {
  /* v8 ignore next */
  private constructor() {}

  /** 主机名归一：去首尾空白、小写、剥一层 IPv6 方括号。 */
  public static normalize(host: string): string {
    const trimmed = host.trim().toLowerCase();
    return trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;
  }

  /** 是否回环主机名。 */
  public static isLoopback(host: string): boolean {
    return LOOPBACK_HOSTS.has(LoopbackHost.normalize(host));
  }
}
