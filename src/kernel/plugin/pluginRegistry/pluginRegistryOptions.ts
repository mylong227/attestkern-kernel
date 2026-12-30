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
  /**
   * 宿主信任记录的归属根（缺省 `AttestHome`）：`install` 把「安装器判定的来源 + 清单摘要」
   * 写进 `<home>/plugin-trust.json`，装载期据此决定是否允许宿主内 import（R4/p02-2）。
   * 测试注入临时家目录，避免污染真实 `~/.attestkern`。
   */
  readonly home?: string | undefined;
  /** 受管 plugin-store 所属工作区。 */
  readonly workspaceRoot?: string | undefined;
  /** 宿主要求升级目标显式声明兼容性。 */
  readonly requireCompatibility?: boolean;
  /** 宿主审批策略的版本引用（不保存策略原文）。 */
  readonly policyRef?: string;
}
