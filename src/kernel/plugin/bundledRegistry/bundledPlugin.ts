import type { PluginManifest } from "../manifest.ts";

/**
 * @beta
 * 打包的示范插件清单（仓库内置，离线可用）。
 *
 * 对应 P2.5「示例插件市场仓库骨架」。这些插件源码位于 `examples/plugins/<name>/`，
 * 由 `BundledSource` 经 `localPath` 解析并供 `plugin install` 复制安装。
 * 未来接远程 registry 后，此处可仅保留「官方推荐」子集，远程源补充长尾。
 */
export interface BundledPlugin extends PluginManifest {
  /** 相对于仓库根目录的插件目录（BundledSource 据此复制安装）。 */
  readonly localPath?: string;
  /** 远程下载地址（若同时有 localPath 则优先本地）。 */
  readonly downloadUrl?: string;
}
