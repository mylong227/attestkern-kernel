import type { WorkspaceTrustOptions } from "./workspaceTrustOptions.ts";

/** loadLayered 的参数。 */
export interface LayeredOptions {
  readonly workspace: string;
  /** 显式配置文件路径（--config），优先于向上查找。 */
  readonly configPath?: string | undefined;
  /** 选中的 profile 名（--profile），PATH 在 profiles/ 下查找。 */
  readonly profile?: string | undefined;
  /**
   * 用户层根目录覆盖（缺省取真实 home）。测试注入隔离 home 用——否则真实机器上的
   * `~/.omniharness/omniharness.json` 会渗进断言（非封闭测试）。
   */
  readonly userHomedir?: string | undefined;
  /**
   * 工作区信任闸。**缺省不启用**（保持库/测试的既有合并语义）；`serve`/`exec` 生产入口
   * 必须传入，否则项目级 `mcpServers`/`approval`/`sandbox`/`baseUrl` 会被直接应用。
   */
  readonly trust?: WorkspaceTrustOptions | undefined;
}
