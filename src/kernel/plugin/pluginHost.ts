import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import { RemotePlugin, type RemotePluginOptions } from './worker/remotePlugin.ts';
import type { PluginWorkerCounters } from './worker/pluginWorkerCounters.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 插件的宿主适配器，负责在宿主和 Worker 之间提供隔离边界。 */
export class PluginHost {
  private static readonly WORKSPACE_PLUGINS_REL = ['.attestkern', 'plugins'] as const;

  public async importPlugin(entryPath: string): Promise<Plugin> {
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

  public createWorker(options: RemotePluginOptions, metrics: PluginWorkerCounters): Plugin {
    return new RemotePlugin(options, metrics);
  }

  public trustStore(dir: string, workspaceRoot?: string, home?: string): Pick<PluginTrustStore, 'decide'> | undefined {
    return this.isOperatorManagedDir(dir, workspaceRoot) ? undefined : new PluginTrustStore(home);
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
  private isOperatorManagedDir(
    pluginsDir: string,
    workspaceRoot: string | undefined,
  ): boolean {
    if (workspaceRoot === undefined) {
      return true;
    }
    return !this.samePath(pluginsDir, join(workspaceRoot, ...PluginHost.WORKSPACE_PLUGINS_REL));
  }

  /**
   * 路径等价（Windows 大小写不敏感）。
   * @param left 路径 a。
   * @param right 路径 b。
   * @returns 等价为 true。
   */
  private samePath(left: string, right: string): boolean {
    const a = resolve(left);
    const b = resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

export const pluginHost = new PluginHost();
