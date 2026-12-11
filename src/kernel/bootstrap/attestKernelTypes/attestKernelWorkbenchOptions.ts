import type { WorkbenchSessionAuthorizer } from "../../workbench/workbenchSessionAuthorizer.ts";

/** 工作台选项（缺省回环 + 内核分配端口）。 */
export interface AttestKernelWorkbenchOptions {
  readonly authorizeSession?: WorkbenchSessionAuthorizer | undefined;
  /** 绑定地址（缺省 `127.0.0.1`；非回环绑定必须给 token，fail-closed）。 */
  readonly host?: string | undefined;
  /** 端口（缺省 0 = 内核分配）。 */
  readonly port?: number | undefined;
  /** 鉴权令牌（缺省回落 `ATTESTKERN_SERVE_TOKEN`；回环绑定可空）。 */
  readonly token?: string | undefined;
  /** CORS 策略（缺省 `'loopback'`；`'*'` 自担风险）。 */
  readonly corsOrigin?: string | undefined;
  /** 历史会话侧边栏数据源（可选）。 */
  readonly discoverSessions?: (() => Promise<readonly string[]>) | undefined;
}
