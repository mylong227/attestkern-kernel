/**
 * 插件体系装配器（M22 迁回）：`plugin.enabled === true` 时构造切片（缺省关 ⇒ undefined，零行为变更）。
 *
 * 装配产物只持**裸注册表**的注册-只读视图（`PluginServiceContainer`）：插件 apply 期间可以注册
 * 自己的工具，但拿不到 `execute` —— 不能借道绕过审批/沙箱（原 2026-10-21 安全模型原样保留）。
 * 权限门禁缺省 denyAll；`plugin.permissions` 显式列出才放行（值域由 `PluginConfigValidator` 核对）。
 * 装载时机由宿主驱动（`loadInstalled()`，async IO 不进同步工厂），与原应用侧 pluginHost 形态一致。
 */

import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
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
    const only = plugin.only?.slice();
    const requireCompatibility = plugin.requireCompatibility === true;
    const workspaceRoot = partial.workspaceRoot;
    // 安装时固定权限和沙箱策略。延迟导入不能让后续环境变更放宽限制。
    const env = KernelEnv.capture();
    // 重复装载时重读目录和信任记录，沿用本宿主的 Worker 计数。
    let installed: import('../plugin/install/loaders.ts').InstalledPluginLoader | undefined;
    const load = async (): Promise<readonly string[]> => {
      const { InstalledPluginLoader, PluginLoader } = await this.loaders();
      const loader = installed ??= new InstalledPluginLoader(PluginLoader.remotePluginsAllowed(env));
      return loader.load(manager, pluginsDir, {
        only,
        requireCompatibility,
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
      });
    };
    let loading: Promise<readonly string[]> | undefined;
    let active: Promise<unknown> | undefined;
    let closed = false;
    let closing: Promise<void> | undefined;
    // 不排队过期审批。关闭先撤销入口，再等待唯一在途管理操作释放资源。
    const manage = async <T>(names: readonly string[], operate: () => Promise<T>): Promise<T> => {
      if (closed || active) throw new AttestError(ErrorCode.CONFLICT, '插件栈正在关闭或变更');
      if (only && names.some(name => !only.includes(name))) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件未列入 plugin.only');
      }
      const pending = Promise.resolve().then(() => KernelEnv.withSnapshot(env, operate));
      active = pending;
      try {
        return await pending;
      } finally {
        active = undefined;
      }
    };
    const registry = async (source?: string | { readonly localDir: string }) => {
      const { InstalledPluginLoader, PluginLoader, PluginRegistry, LocalDirSource } = await this.loaders();
      const loader = installed ??= new InstalledPluginLoader(PluginLoader.remotePluginsAllowed(env));
      const options = typeof source === 'object' ? { sources: [new LocalDirSource(source.localDir)] }
        : source ? { registryFile: source } : {};
      return new PluginRegistry({ pluginsDir, workspaceRoot, requireCompatibility, ...options }, loader);
    };
    return {
      pluginsDir,
      previewUpgrade: (name, file, signal) => manage([name], async () =>
        (await registry(file)).previewUpgrade(name, manager, signal)),
      upgrade: (name, approval, file) => manage([name], async () =>
        (await registry(file)).upgrade(name, manager, approval)),
      applyProfile: (profile, file) => {
        const target = { ...profile, plugins: [...profile.plugins] };
        return manage(target.plugins, async () => {
          const { PluginProfileStore } = await this.loaders();
          return new PluginProfileStore(workspaceRoot).applyProfile(
            manager, pluginsDir, await registry(file), target);
        });
      },
      loadInstalled: () => {
        loading ??= manage([], load).finally(() => { loading = undefined; });
        return loading;
      },
      registerService: (name, service) => manage([], () => manager.registerService(name, service)),
      names: () => manager.names(),
      uninstall: (name) => manage([name], () => manager.uninstall(name)),
      disposeAll: () => {
        closed = true;
        closing ??= Promise.allSettled([active]).then(() => manager.disposeAll()).catch(error => {
          // 只允许再次核对关闭，禁止在失败后重新装载或变更插件。
          closing = undefined;
          throw error;
        });
        return closing;
      },
    };
  }
}
