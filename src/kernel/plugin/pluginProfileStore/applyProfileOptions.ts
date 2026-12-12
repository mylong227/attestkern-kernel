
/**
 * @beta
 * 激活选项（事件回调，便于 UI/RPC 实时反馈）。
 */
export interface ApplyProfileOptions {
  readonly onInstall?: (name: string) => void;
  readonly onLoad?: (name: string) => void;
  readonly onUnload?: (name: string) => void;
  readonly onError?: (name: string, error: unknown) => void;
  /**
   * 工作区根（R4/p02-2）：用于识别「默认插件目录 `<workspaceRoot>/.attestkern/plugins`」——
   * 该目录下的清单自述 `source` 可被工作区写盘改写，装载必须凭宿主安装记录。
   * 缺省视为**调用方自管的目录**（与自定义 `plugin.dir` 同口径）：直接走既有宿主 import 口径。
   */
  readonly workspaceRoot?: string;
}
