import { pathToFileURL } from 'node:url';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import { RemotePlugin, type RemotePluginOptions } from './worker/remotePlugin.ts';
import type { PluginWorkerCounters } from './worker/pluginWorkerCounters.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 插件的宿主适配器，负责在宿主和 Worker 之间提供隔离边界。 */
export class PluginHost {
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

  /** 旧的无作用域记录只用于说明降权原因。 */
  public trustStore(home?: string): Pick<PluginTrustStore, 'decide'> | undefined {
    return new PluginTrustStore(home);
  }
}

export const pluginHost = new PluginHost();
