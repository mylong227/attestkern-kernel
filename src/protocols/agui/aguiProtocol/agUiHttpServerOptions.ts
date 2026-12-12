import type { AgUiAgentRunner } from "./agUiAgentRunner.ts";

/** AG-UI SSE 服务依赖。 */
export interface AgUiHttpServerOptions {
  readonly authorize?: import('../../../contracts/ports/security/httpOperationAuthorizer.ts').HttpOperationAuthorizer;
  /** 运行器（真实装配或测试替身）。 */
  readonly run: AgUiAgentRunner;
  /** 监听地址（缺省 127.0.0.1；非回环绑定必须配令牌，否则拒绝启动）。 */
  readonly host?: string;
  /** 请求体上限（字节，缺省 1 MiB）。 */
  readonly maxBodyBytes?: number;
  /**
   * Bearer 令牌（2026-10-27 审计收口）：非空时除探活外一律要求鉴权。
   * 缺省回落 `ATTESTKERN_SERVE_TOKEN` 环境变量（与主 serve 共用一把钥匙）。
   */
  readonly token?: string;
  /**
   * 运维限额的 `limits` 段（2026-12-12 CR4）。
   *
   * 宿主应把已解析配置的 `limits` 传进来：连接上限按「配置 > 环境变量 > 数据默认值」
   * 解析（`RuntimeLimits.httpMaxConnections`），而不是只读 `defaults()` —— 后者让
   * `ATTESTKERN_HTTP_MAX_CONNECTIONS` 与 `attestkern.json` 对内核自带端点完全无效。
   */
  readonly limits?: import('../../../contracts/ports/config/runtimeLimits/runtimeLimitsConfig.ts').RuntimeLimitsConfig;
}
