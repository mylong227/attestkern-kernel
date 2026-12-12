import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { PluginManifest } from './manifest.ts';
import type { PluginManager } from './pluginManager.ts';
import { RemotePlugin } from './worker/remotePlugin.ts';
import { PluginRegistry } from './pluginRegistry.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { RegistrySourcesShared } from './registrySourcesShared.ts';
import { ENV, KernelEnv } from '../config/kernelEnv.ts';
import { log } from '../util/logger.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * PluginLoader — 宿主类：收拢本模块原顶层内部函数（C7 顶层函数收敛），提供统一命名空间。
 */
export class PluginLoader {
  /** 默认插件目录相对工作区根的路径（`<workspaceRoot>/.attestkern/plugins`）。 */
  private static readonly WORKSPACE_PLUGINS_REL = ['.attestkern', 'plugins'] as const;

  /**
   * 动态导入本地/内置可信插件。
   * @param entryPath - entryPath
   * @returns {Promise<Plugin>} - result
   */
  public static async importPlugin(entryPath: string): Promise<Plugin> {
    const module = await import(pathToFileURL(entryPath).href);
    const plugin = module.default as Plugin | undefined;
    if (
      plugin === undefined ||
      plugin === null ||
      typeof plugin.apply !== 'function' ||
      typeof plugin.meta?.name !== 'string'
    ) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `默认导出无效（需为 { meta, apply }）`);
    }
    return plugin;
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
    return existsSync(dir) ? readdirSync(dir) : [];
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
  public static remotePluginsAllowed(env: NodeJS.ProcessEnv = KernelEnv.current()): boolean {
    return env[ENV.allowRemotePlugins] === '1';
  }

  /**
   * 扫 pluginsDir，逐个加载 entry 并 register 进 PluginManager。
   *
   * 设计要点（闭环 G-B 运行时加载）：
   * - 仅加载未注册过的插件（按目录名去重），重复调用幂等，不重复注册工具。
   * - **远程源插件默认不加载**（`source==='remote'`）：VM 只是纵深防御，不是安全边界；
   *   需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行，放行后仍走受限 VM。
   * - 本地/内置源走普通动态 import（同源可信）——但**默认工作区目录**下必须由宿主信任记录
   *   背书（R4/p02-2）：该目录在 `<workspaceRoot>/.attestkern/plugins`，`write_file` 可写，
   *   磁盘清单的 `source` 自述不可信；记录缺失/损坏/摘要不符 ⇒ 按不可信（Worker）处理并告警。
   *   自定义 `plugin.dir`（非默认工作区路径）视为**运维托管**：清单自述 bundled/local 即可
   *   宿主 import（保住本地开发工作流）。
   * - 单插件坏不影响其余：onError 回调上报，否则整轮抛错。
   * - 绑定到与 Agent 同一 `port.tools` 的容器时，插件 apply 内 `get('port.tools').register(...)`
   *   注册的工具直接进 Agent 工具表——这就是「市场安装 → 运行时可用」的闭环。
   *
   * @param manager 插件管理器（register 落点）。
   * @param pluginsDir 插件目录（`plugin.dir` 或默认工作区路径）。
   * @param onError 单件失败回调（缺省抛错）。
   * @param only 仅加载指定插件名（Profile 激活子集用）；缺省加载全部已安装。
   * @param workspaceRoot 工作区根：用于识别「默认插件目录必须凭宿主记录」；缺省视为自定义目录。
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
    if (!existsSync(pluginsDir)) {
      return [];
    }
    const allow = only === undefined ? undefined : new Set(only);
    const remoteAllowed = PluginLoader.remotePluginsAllowed();
    const operatorManaged = PluginLoader.isOperatorManagedDir(pluginsDir, workspaceRoot);
    // 运维托管目录不查记录（本地开发工作流）；默认工作区目录必须凭安装记录。
    const trustStore = operatorManaged ? undefined : new PluginTrustStore(trustHome);
    const loaded: string[] = [];
    const existing = new Set(manager.names());
    for (const entry of PluginLoader.safeReaddir(pluginsDir)) {
      if (existing.has(entry)) {
        continue;
      }
      if (allow !== undefined && !allow.has(entry)) {
        continue;
      }
      const dir = join(pluginsDir, entry);
      const manifestPath = join(dir, 'attestkern.plugin.json');
      if (!existsSync(manifestPath)) {
        continue;
      }
      const manifestText = RegistrySourcesShared.readManifestText(manifestPath);
      const manifest = RegistrySourcesShared.parseManifest(manifestText);
      const entryFile = manifest.entry ?? 'index.js';
      try {
        // 2026-11-11 审计 P1：entry 直取自磁盘上的**不可信清单**——绝对路径 / `..` /
        // 反斜杠 / shell 元字符都会进 spawn 命令行（wrapCommand 场景）或跨目录 import。
        // 白名单：相对 POSIX 路径段，仅安全字符集（含 `..` 段拒绝）——越界一律拒绝加载。
        // 注意：校验必须在 try 内，否则一个坏 entry 会让整轮装载直接抛出、onError 收不到。
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*\/?[A-Za-z0-9._-]*$/u.test(entryFile) || entryFile.includes('..') || entryFile.includes('\\')) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
            `插件 entry 非法（含路径穿越、绝对路径、反斜杠或 shell 元字符）：${String(JSON.stringify(entryFile))}`,
          );
        }
        // `remote` 默认拒绝加载（需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行）；**缺失/损坏的
        // source** 按不可信处理但仍在 Worker 中加载——手工放进 pluginsDir 的本地插件通常不写
        // source，直接拒绝会把「本地开发插件」一并打死（2026-10-21 口径修正）。
        if (manifest.source === 'remote' && !remoteAllowed) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
            `远程插件默认不加载（需 Worker 进程隔离）；如确需加载请设 ATTESTKERN_ALLOW_REMOTE_PLUGINS=1`,
          );
        }
        // 信任判定：默认工作区目录只认宿主安装记录；运维托管目录认可清单自述 bundled/local。
        const trust = PluginLoader.hostTrustOf(entry, manifest.source, manifestText ?? '', trustStore);
        if (trustStore !== undefined && !trust.trusted) {
          log.warn('plugin.load.untrusted_source', {
            plugin: entry,
            isolation: 'worker',
            reason: trust.reason,
          });
        }
        const plugin: Plugin = trust.trusted
          ? await PluginLoader.importPlugin(join(dir, entryFile))
          : new RemotePlugin({
              // 2026-11-12 审计 P2（M52）：manifest.name 是不可信 JSON——不过 safeName 白名单
              // 就进 plugin-store 路径（`../` 逃逸）；安装路径已有 safeName，此处对齐。
              name: PluginRegistry.sanitizeName(manifest.name ?? entry),
              entryPath: join(dir, entryFile),
              ...(manifest.version !== undefined ? { version: manifest.version } : {}),
              ...(manifest.permissions !== undefined ? { permissions: manifest.permissions } : {}),
              ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
            });
        await manager.register(plugin);
        loaded.push(entry);
      } catch (error) {
        if (onError !== undefined) {
          onError(entry, error);
        } else {
          throw error;
        }
      }
    }
    return loaded;
  }

  /**
   * 目录是否「运维托管」：非默认工作区路径（自定义 `plugin.dir`）或调用方未给工作区根。
   *
   * 未给 `workspaceRoot` 时按自定义目录处理是**向后兼容**口径：直接调用本方法的宿主
   * （CLI/测试/自定义装配）显式传的就是它自管的目录；默认工作区路径的调用方必须传
   * `workspaceRoot`（运行时经 `PluginStackAssembler` 恒传）。
   * @param pluginsDir 插件目录。
   * @param workspaceRoot 工作区根（缺省 = 调用方自管目录）。
   * @returns 运维托管为 true（不查宿主信任记录）。
   */
  private static isOperatorManagedDir(
    pluginsDir: string,
    workspaceRoot: string | undefined,
  ): boolean {
    if (workspaceRoot === undefined) {
      return true;
    }
    return !PluginLoader.samePath(pluginsDir, join(workspaceRoot, ...PluginLoader.WORKSPACE_PLUGINS_REL));
  }

  /**
   * 路径等价（Windows 大小写不敏感）。
   * @param left 路径 a。
   * @param right 路径 b。
   * @returns 等价为 true。
   */
  private static samePath(left: string, right: string): boolean {
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  /**
   * 该插件是否可在**宿主进程内** import。
   *
   * - 运维托管目录：清单自述 bundled/local 即可（既有本地开发口径）。
   * - 默认工作区目录：只认宿主安装记录（记录命中 + 摘要一致 + 安装来源为 bundled/local）。
   *   记录缺失/损坏/摘要不符/来源为 remote ⇒ 不可信（由调用方转 Worker 并留日志）。
   * @param name 安装目录名（记录键）。
   * @param declaredSource 磁盘清单自述来源（不可信输入）。
   * @param manifestText 磁盘清单原文。
   * @param store 信任记录（运维托管目录为 undefined）。
   * @returns 是否可信 + 不可信原因。
   */
  private static hostTrustOf(
    name: string,
    declaredSource: PluginManifest['source'],
    manifestText: string,
    store: PluginTrustStore | undefined,
  ): { readonly trusted: boolean; readonly reason?: string | undefined } {
    if (store === undefined) {
      return { trusted: declaredSource === 'bundled' || declaredSource === 'local' };
    }
    const decision = store.decide(name, manifestText);
    if (decision.trusted && (decision.source === 'bundled' || decision.source === 'local')) {
      return { trusted: true };
    }
    return {
      trusted: false,
      reason: decision.trusted
        ? `信任记录来源为 ${String(decision.source)}：非宿主同源（bundled/local）`
        : `信任记录未背书（${String(decision.code ?? 'unknown')}）：${String(decision.detail)}`,
    };
  }
}
