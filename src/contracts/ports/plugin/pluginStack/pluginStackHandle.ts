
/**
 * 插件体系切片（M22 迁回）：组合根装配产物，并入 `ResolvedConfig`。
 *
 * 为什么只暴露结构子集（capabilityStack 同款纪律）：消费方不认识 `PluginManager` 具体类，
 * 组合根可换实现；插件工具经降级容器只可注册/列举（`PluginServiceContainer`），
 * 不能借道执行宿主工具绕过审批/沙箱。
 */
import type { PluginUpgradePreview } from '../pluginUpgradePreview.ts';
import type { PluginUpgradeApproval } from '../pluginUpgradeApproval.ts';
import type { PluginProfile } from '../pluginProfile.ts';
import type { ApplyProfileResult } from '../applyProfileResult.ts';

export interface PluginStackHandle {
  /** 插件目录（配置 `plugin.dir` 或缺省 `<workspaceRoot>/.attestkern/plugins`）。 */
  readonly pluginsDir: string;
  /** 装载目录下已安装插件并应用（权限门禁 → apply → 工具注册）。返回装载成功的插件名。 */
  loadInstalled(): Promise<readonly string[]>;
  /** 从宿主指定的目录索引或已配置来源预览，索引路径不进入批准记录。 */
  previewUpgrade?(name: string, source?: string | { readonly localDir: string }, signal?: AbortSignal): Promise<PluginUpgradePreview>;
  upgrade?(name: string, approval: PluginUpgradeApproval, source?: string | { readonly localDir: string }): Promise<PluginUpgradePreview>;
  applyProfile?(profile: PluginProfile, source?: string | { readonly localDir: string }): Promise<ApplyProfileResult>;
  /** 注册宿主服务并唤醒等待者（依赖就绪即启动）。 */
  registerService(name: string, service: unknown): Promise<void>;
  /** 已注册插件名。 */
  names(): readonly string[];
  /** 卸载插件（逆序 effect 清理 + 工具回收）。 */
  uninstall(name: string): Promise<void>;
  /** 逆序清理全部已启动插件（宿主关闭时调用）。 */
  disposeAll(): Promise<void>;
}
