/**
 * 插件体系装配器（M22 迁回）：`plugin.enabled === true` 时构造切片（缺省关 ⇒ undefined，零行为变更）。
 *
 * 装配产物只持**裸注册表**的注册-只读视图（`PluginServiceContainer`）：插件 apply 期间可以注册
 * 自己的工具，但拿不到 `execute` —— 不能借道绕过审批/沙箱（原 2026-10-21 安全模型原样保留）。
 * 权限门禁缺省 denyAll；`plugin.permissions` 显式列出才放行（值域由 `PluginConfigValidator` 核对）。
 * 装载时机由宿主驱动（`loadInstalled()`，async IO 不进同步工厂），与原应用侧 pluginHost 形态一致。
 */

import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { join } from 'node:path';
import { log } from '../util/api/logging.ts';
import { Container } from '../composition/container.ts';
import { ALL_PERMISSIONS, PluginManager, PermissionGate } from '../plugin/install/permissions.ts';
import { ServiceKeys } from '../../contracts/ports/composition/serviceKeys.ts';
import { KernelEnv } from './kernelEnv.ts';
import type { PluginPermission } from '../../contracts/ports/plugin/pluginPermission.ts';
import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { PluginStackHandle } from '../../contracts/ports/plugin/pluginStack/pluginStackHandle.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import { ConfigPathResolver } from './configPathResolver.ts';

export class PluginStackAssembler {
  public constructor(
    private readonly resolvePath = ConfigPathResolver.resolve,
    private readonly loaders = () => import('../plugin/install/loaders.ts'),
  ) {}

  /**
   * 装配插件切片。
   * @param partial 未解析配置（读 `plugin` 段与 `workspaceRoot`）。
   * @param tools **裸**工具注册表（插件工具注册的落点；装饰器不转发 register）。
   * @param sandbox 运行时沙箱端口（远程插件宿主据此取得 OS 级隔离；缺它即 fail-closed 拒载）。
   * @returns 切片；未开启时 undefined。
   */
  public assemble(
    partial: AttestConfig,
    tools: ToolPort,
    sandbox: SandboxPort,
  ): PluginStackHandle | undefined {
    const plugin = partial.plugin;
    if (plugin?.enabled !== true) {
      return undefined;
    }
    const container = new Container();
    container.register(ServiceKeys.tools, tools);
    container.register(ServiceKeys.sandbox, sandbox);
    // 配置里的权限串已由 `PluginConfigValidator` 对 ALL_PERMISSIONS 核对；此处再收敛一次（防绕过校验直调工厂）。
    const requested = (plugin.permissions ?? []).filter(
      (value): value is PluginPermission => (ALL_PERMISSIONS as readonly string[]).includes(value),
    );
    const manager = new PluginManager(container, PermissionGate.fromList(requested));
    // R4/p07-6：`plugin.dir` 统一按工作区根解析 + 工作区遏制（显式值不再落到进程 cwd）。
    // 缺省值走同一解析器（`<ws>/.attestkern/plugins`），「缺省 vs 显式」不再两套基准。
    const pluginsDir =
      plugin.dir === undefined
        ? this.resolvePath(
            'plugin.dir',
            join('.attestkern', 'plugins'),
            partial.workspaceRoot,
          )
        : this.resolvePath('plugin.dir', plugin.dir, partial.workspaceRoot);
    const only = plugin.only;
    const workspaceRoot = partial.workspaceRoot;
    // 安装时固定权限和沙箱策略。延迟导入不能让后续环境变更放宽限制。
    const env = KernelEnv.capture();
    // 重复装载时重读目录和信任记录，沿用本宿主的 Worker 计数。
    let installed: import('../plugin/install/loaders.ts').InstalledPluginLoader | undefined;
    const load = async (): Promise<readonly string[]> => {
      const { InstalledPluginLoader, PluginLoader } = await this.loaders();
      const loader = installed ??= new InstalledPluginLoader(PluginLoader.remotePluginsAllowed(env));
      return KernelEnv.withSnapshot(env, () => loader.load(manager, pluginsDir, {
        only,
        workspaceRoot,
        onMissing: () => {
          log.warn('plugin.dir.missing', {
            pluginsDir,
            note: '插件目录不存在：本次装载为空（路径按工作区根解析，见 config plugin.dir）',
          });
        },
        // 逐件告警，单个坏插件不影响其他条目。
        onError: (name, error) => {
          log.warn('plugin.load.failed', { plugin: name, error: ErrorMessage.of(error) });
        },
      }));
    };
    let loading: Promise<readonly string[]> | undefined;
    return {
      pluginsDir,
      loadInstalled: () => {
        loading ??= load().finally(() => { loading = undefined; });
        return loading;
      },
      registerService: (name, service) => manager.registerService(name, service),
      names: () => manager.names(),
      uninstall: (name) => manager.uninstall(name),
      disposeAll: async () => {
        try {
          await loading;
        } finally {
          await manager.disposeAll();
        }
      },
    };
  }
}
