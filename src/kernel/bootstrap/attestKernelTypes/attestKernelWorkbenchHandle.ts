import type { WorkbenchHub } from "../../workbench/workbenchHub.ts";
import type { WorkbenchServer } from "../../workbench/workbenchServer.ts";

/** 工作台句柄（UI 只做呈现所需的一切）。 */
export interface AttestKernelWorkbenchHandle {
  readonly server: WorkbenchServer;
  readonly hub: WorkbenchHub;
  readonly host: string;
  readonly port: number;
  /** `/health` 地址。 */
  readonly url: string;
  /** 浏览器 UI 入口（带 token；未配 token 时等于 `url`）。 */
  readonly token: string | undefined;
}
