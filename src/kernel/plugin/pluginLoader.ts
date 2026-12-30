import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { PluginManifest } from './manifest.ts';
import type { PluginManager } from './pluginManager.ts';
import { RegistrySourcesShared } from './registrySourcesShared.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { InstalledPluginLoader } from './installedPluginLoader.ts';
import { pluginHost } from './pluginHost.ts';

/** 保留 /runtime 的既有静态装载接口。 */
export class PluginLoader {
  /**
   * 动态导入本地/内置可信插件。
   * @param entryPath - entryPath
   * @returns {Promise<Plugin>} - result
   */
  public static async importPlugin(entryPath: string): Promise<Plugin> {
    return pluginHost.importPlugin(entryPath);
  }

  /**
   * 从清单读取元数据（entry / source）。
   *
   * 容错口径与 registry 源**同一实现**（`RegistrySourcesShared.parseManifest`）：坏 JSON /
   * 非对象 JSON 返回空对象按「无清单」处理，不得让一份坏清单连坐整轮装载/搜索。
   * @param manifestPath - manifestPath
   * @returns {Partial<PluginManifest>} - result
   */
  public static readManifest(manifestPath: string): Partial<PluginManifest> {
    return RegistrySourcesShared.readManifest(manifestPath);
  }

  /**
   * 安全列目录（不存在返回空）。
   * @param dir - dir
   * @returns {string[]} - result
   */
  public static safeReaddir(dir: string): string[] {
    return RegistrySourcesShared.safeReaddir(dir);
  }

  /**
   * 是否允许加载**远程来源**的插件（默认禁止，需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行）。
   *
   * 为什么默认禁止（2026-10-21）：VM 沙箱不是安全边界（宿主端口对象的方法仍带宿主
   * `Function`），而市场安装的远程插件是不可信代码。把「加载不可信代码」变成显式选择，
   * 默认只加载 bundled/local 这些同源可信插件；需要时由部署者一次性开启。
   * @param env 环境变量（测试可注入）。
   * @returns 允许远程插件时为 true。
   */
  public static remotePluginsAllowed(env: NodeJS.ProcessEnv = adapterEnvironment.current()): boolean {
    return env[ENV.allowRemotePlugins] === '1';
  }

  /**
   * 扫 pluginsDir，逐个加载 entry 并 register 进 PluginManager。
   *
   * 设计要点（闭环 G-B 运行时加载）：
   * - 仅加载未注册过的插件（按目录名去重），重复调用幂等，不重复注册工具。
   * - **远程源插件默认不加载**（`source==='remote'`）：VM 只是纵深防御，不是安全边界；
   *   需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行，放行后仍走受限 VM。
   * - 只有匹配安装代次、清单与制品的本地和内置源可以宿主导入。其余裸目录仅走受限 Worker。
   * - 单插件坏不影响其余：onError 回调上报，否则整轮抛错。
   * - 绑定到与 Agent 同一 `port.tools` 的容器时，插件 apply 内 `get('port.tools').register(...)`
   *   注册的工具直接进 Agent 工具表——这就是「市场安装 → 运行时可用」的闭环。
   *
   * @param manager 插件管理器（register 落点）。
   * @param pluginsDir 插件目录（`plugin.dir` 或默认工作区路径）。
   * @param onError 单件失败回调（缺省抛错）。
   * @param only 仅加载指定插件名（Profile 激活子集用）；缺省加载全部已安装。
   * @param workspaceRoot 受管插件的数据根所属工作区。
   * @param trustHome 信任记录归属根（测试注入；缺省 `AttestHome`）。
   * @returns 本次新加载的插件名列表。
   */
  public static async loadInstalledPlugins(
    manager: PluginManager,
    pluginsDir: string,
    onError?: (name: string, error: unknown) => void,
    only?: readonly string[],
    workspaceRoot?: string,
    trustHome?: string,
  ): Promise<string[]> {
    const loader = new InstalledPluginLoader(PluginLoader.remotePluginsAllowed());
    return loader.load(manager, pluginsDir, { onError, only, workspaceRoot, trustHome });
  }
}
