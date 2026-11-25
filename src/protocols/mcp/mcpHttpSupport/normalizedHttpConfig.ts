
/** 归一化后的配置（构造期校验一次，运行时不再重复判断）。 */
export interface NormalizedHttpConfig {
  /** 绑定主机。 */
  readonly host: string;
  /** 绑定端口。 */
  readonly port: number;
  /** 去尾斜杠后的端点路径。 */
  readonly path: string;
  /** 请求体字节上限。 */
  readonly bodyLimitBytes: number;
  /** 读取请求体超时毫秒。 */
  readonly readTimeoutMs: number;
  /** CORS 允许来源（`loopback` 哨兵 = 仅回环回显）。 */
  readonly corsOrigin: string;
  /** Bearer 令牌（空串 = 未启用鉴权）。 */
  readonly token: string;
}
