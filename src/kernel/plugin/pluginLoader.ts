import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { PluginManifest } from './manifest.ts';
import type { PluginManager } from './pluginManager.ts';
import { RemotePlugin } from './worker/remotePlugin.ts';
import { PluginRegistry } from './pluginRegistry.ts';
import { ENV, KernelEnv } from '../config/kernelEnv.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * PluginLoader — 宿主类：收拢本模块原顶层内部函数（C7 顶层函数收敛），提供统一命名空间。
 */
export class PluginLoader {
  /**
   * 动态导入本地/内置可信插件。
   * @param {string} entryPath - entryPath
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
   * @param {string} manifestPath - manifestPath
   * @returns {Partial<PluginManifest>} - result
   */
  public static readManifest(manifestPath: string): Partial<PluginManifest> {
    try {
      // 2026-11-13 二轮审查：非对象 JSON（数组/标量）与坏 JSON 同一容错语义——
      // 返回空对象让上游按「无清单」处理，`[1,2,3]` 不得穿透成 manifest。
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return {};
      }
      return parsed as Partial<PluginManifest>;
    } catch {
      return {};
    }
  }

  /**
   * 安全列目录（不存在返回空）。
   * @param {string} dir - dir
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
   * - 本地/内置源走普通动态 import（同源可信）。
   * - 单插件坏不影响其余：onError 回调上报，否则整轮抛错。
   * - 绑定到与 Agent 同一 `port.tools` 的容器时，插件 apply 内 `get('port.tools').register(...)`
   *   注册的工具直接进 Agent 工具表——这就是「市场安装 → 运行时可用」的闭环。
   *
   * @param only 仅加载指定插件名（Profile 激活子集用）；缺省加载全部已安装。
   * @returns 本次新加载的插件名列表。
   */
  public static async loadInstalledPlugins(
    manager: PluginManager,
    pluginsDir: string,
    onError?: (name: string, error: unknown) => void,
    only?: readonly string[],
    workspaceRoot?: string,
  ): Promise<string[]> {
    if (!existsSync(pluginsDir)) {
      return [];
    }
    const allow = only === undefined ? undefined : new Set(only);
    const remoteAllowed = PluginLoader.remotePluginsAllowed();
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
      const manifest = PluginLoader.readManifest(manifestPath);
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
        // 只有**显式声明** bundled/local 的插件才走宿主 import（同源可信）。
        // `remote` 默认拒绝加载（需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行）；**缺失/损坏的 source** 按不可信
        // 处理但仍在 Worker 中加载——手工放进 pluginsDir 的本地插件通常不写 source，
        // 直接拒绝会把「本地开发插件」一并打死（2026-10-21 口径修正）。
        const trusted = manifest.source === 'bundled' || manifest.source === 'local';
        if (manifest.source === 'remote' && !remoteAllowed) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
            `远程插件默认不加载（需 Worker 进程隔离）；如确需加载请设 ATTESTKERN_ALLOW_REMOTE_PLUGINS=1`,
          );
        }
        const plugin: Plugin = trusted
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
}
