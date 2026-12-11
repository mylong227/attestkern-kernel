import { type BundledPlugin } from "../bundledRegistry.ts";
import { type RegistrySource, type RemoteDownloader } from "../registrySources.ts";

/**
 * @beta
 * PluginRegistry 选项。
 */
export interface PluginRegistryOptions {
  /** 已安装插件目录。 */
  readonly pluginsDir: string;
  /** 自定义源（缺省=本地+打包+远程）。 */
  readonly sources?: readonly RegistrySource[];
  /** 远程索引地址。 */
  readonly registryUrl?: string;
  /** 本地 catalog 占位文件路径（真实 registry 占位服务，离线可用）。 */
  readonly registryFile?: string;
  /** catalog 内 localPath 的解析基准（缺省=catalog 所在目录）。 */
  readonly registryBaseDir?: string;
  /** 打包清单（缺省用 BUNDLED_PLUGINS）。 */
  readonly bundledPlugins?: readonly BundledPlugin[];
  /** 打包插件的基准目录（localPath 解析用）。 */
  readonly bundledBaseDir?: string;
  /** 远程下载器（测试可注入）。 */
  readonly downloader?: RemoteDownloader;
}
