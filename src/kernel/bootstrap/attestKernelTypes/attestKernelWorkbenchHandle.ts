import type { WorkbenchHub } from "../../workbench/workbenchHub.ts";
import type { WorkbenchServer } from "../../workbench/workbenchServer.ts";
import type { WorkbenchTokenSource } from "../../workbench/workbenchServer/workbenchTokenSource.ts";

/** 工作台句柄（UI 只做呈现所需的一切）。 */
export interface AttestKernelWorkbenchHandle {
  readonly server: WorkbenchServer;
  readonly hub: WorkbenchHub;
  /** 监听主机（IPv6 加方括号，可直接拼 `host:port`）。 */
  readonly host: string;
  readonly port: number;
  /** `/health` 地址。 */
  readonly url: string;
  /**
   * 浏览器 UI 入口令牌（**生效**值：显式 option 或 `ATTESTKERN_SERVE_TOKEN` 回落；
   * 未启用鉴权时为 `undefined`）。
   */
  readonly token: string | undefined;
  /**
   * 令牌来源三档（R4/p08-4）：`option` / `env` / `none`。
   *
   * `capabilities().securityPosture.workbenchToken` 由 `token` 判定，本字段让
   * 「令牌从哪来」在句柄上可读——三档姿态文案与它同源。
   */
  readonly tokenSource: WorkbenchTokenSource;
}
