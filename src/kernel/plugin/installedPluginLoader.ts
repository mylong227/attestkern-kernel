import { join } from 'node:path';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import { Manifest, type PluginManifest } from './manifest.ts';
import type { PluginManager } from './pluginManager.ts';
import { pluginFiles, type PluginFiles } from './pluginFiles.ts';
import { PluginReleaseStore } from './pluginReleaseStore.ts';
import { PluginDeadline } from './pluginDeadline.ts';
import type { AsyncFileLock } from '../util/api/locks.ts';
import { log } from '../util/api/logging.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { pluginHost, type PluginHost } from './pluginHost.ts';
import { PluginWorkerMetrics } from './worker/pluginWorkerMetrics.ts';
import { PluginWorkerCounters } from './worker/pluginWorkerCounters.ts';

/** 按本次装配的远程策略装载插件。目录、清单原文和信任记录每次重新读取。 */
export class InstalledPluginLoader {
  private readonly metrics = new PluginWorkerCounters(PluginWorkerMetrics);

  public constructor(
    public readonly remoteAllowed: boolean,
    private readonly files: Pick<PluginFiles, 'entries' | 'exists' | 'readManifestText' | 'parseManifest'> = pluginFiles,
    private readonly host: Pick<PluginHost, 'importPlugin' | 'createWorker' | 'trustStore'> = pluginHost,
  ) {}

  /** 限定装载范围，缺少 onError 时将单个插件的错误传给宿主。 */
  public async load(
    manager: PluginManager,
    pluginsDir: string,
    options: {
      readonly workspaceRoot?: string | undefined;
      readonly trustHome?: string | undefined;
      readonly only?: readonly string[] | undefined;
      readonly onError?: ((name: string, error: unknown) => void) | undefined;
      readonly onMissing?: () => void;
      readonly preflight?: boolean;
      readonly expectedRelease?: string | undefined;
      readonly checkTarget?: (id: string, declared: PluginManifest['contributions']) => void;
      readonly writer?: AsyncFileLock;
      readonly beforeReady?: () => void;
      readonly requireCompatibility?: boolean;
    } = {},
  ): Promise<string[]> {
    const store = new PluginReleaseStore({ pluginsDir, workspaceRoot: options.workspaceRoot, home: options.trustHome });
    if (!options.writer) await store.reconcile();
    const entries = this.files.entries(pluginsDir);
    if (entries === undefined) {
      options.onMissing?.();
      return [];
    }
    const { only, onError, workspaceRoot, trustHome } = options;
    const allow = only === undefined ? undefined : new Set(only);
    const legacy = this.host.trustStore(trustHome);
    const loaded: string[] = [];
    const existing = new Set(manager.names());
    for (const entry of entries) {
      if (existing.has(entry) && !options.preflight) {
        continue;
      }
      if (allow !== undefined && !allow.has(entry)) {
        continue;
      }
      const dir = join(pluginsDir, entry);
      const manifestPath = join(dir, 'attestkern.plugin.json');
      if (!this.files.exists(manifestPath)) {
        continue;
      }
      let runtime: AsyncFileLock | undefined;
      let writer: AsyncFileLock | undefined;
      try {
        const observed = store.current(entry);
        if (observed) {
          if (!options.writer) writer = await store.lease(entry, 'write');
          if (!existing.has(entry)) runtime = await store.lease(entry, 'runtime');
        }
        const release = store.current(entry);
        if (observed?.id !== release?.id || (options.expectedRelease && options.expectedRelease !== release?.id)) {
          throw new AttestError(ErrorCode.CONFLICT, '组合插件代次已变更，拒绝启动');
        }
        const directory = release ? store.verified(entry, release) : dir;
        const manifestText = this.files.readManifestText(join(directory, 'attestkern.plugin.json'));
        if (!release && (store.pending().includes(entry) || store.trust.decide(entry, manifestText ?? '').releaseId || options.preflight)) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, '缺失受管插件批准记录');
        }
        const raw = this.files.parseManifest(manifestText);
        const manifest = { name: entry, version: '', ...raw };
        Manifest.check(manifest, options.requireCompatibility);
        if (manifest.name !== entry || (release && !Manifest.sameSet(release.permissions, manifest.permissions ?? []))) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, '安装身份或批准范围不符');
        }
        manager.assertAllowed?.(manifest);
        if (manager.inspect?.(entry, manifest.contributions).conflicts.length) {
          throw new AttestError(ErrorCode.CONFLICT, '插件工具或 RPC 所有权冲突');
        }
        const entryFile = this.checkedEntry(manifest.entry ?? 'index.js', manifest.source);
        if (!this.files.exists(join(directory, entryFile))) throw new AttestError(ErrorCode.NOT_FOUND, '插件入口文件缺失');
        if (options.preflight) {
          if (existing.has(entry) && manager.inspect(entry).releaseId !== release?.id) {
            throw new AttestError(ErrorCode.VERIFICATION_FAILED, '运行插件与批准的制品不一致');
          }
          options.checkTarget?.(release!.id, manifest.contributions);
          loaded.push(entry);
          continue;
        }
        options.writer?.guard();
        const trusted = release && release.source !== 'remote';
        if (!trusted) {
          const decision = legacy?.decide(entry, manifestText ?? '');
          log.warn('plugin.load.untrusted_source', {
            plugin: entry,
            isolation: 'worker',
            reason: decision?.code ?? '未取得宿主制品授权',
          });
        }
        let plugin: Plugin;
        if (trusted) {
          const loading = this.host.importPlugin(join(directory, entryFile));
          try {
            plugin = await new PluginDeadline().wait(loading);
          } catch (error) {
            const retained = runtime!;
            runtime = undefined;
            void Promise.allSettled([loading]).then(() => retained.release());
            throw error;
          }
        } else {
          plugin = this.host.createWorker({
            name: manifest.name,
            entryPath: join(directory, entryFile),
            ...(raw.version !== undefined ? { version: raw.version } : {}),
            ...(manifest.permissions !== undefined ? { permissions: manifest.permissions } : {}),
            ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
          }, this.metrics);
        }
        const binding = release && runtime
          ? { artifact: release.artifact, releaseId: release.id, worker: !trusted, lease: runtime,
            ...(options.beforeReady && { beforeReady: options.beforeReady }) }
          : undefined;
        await manager.register(plugin, binding, manifest);
        runtime = undefined;
        if (manager.isStarted?.(entry) === false) {
          await manager.uninstall(entry);
          throw new AttestError(ErrorCode.NOT_READY, '插件依赖尚未就绪');
        }
        loaded.push(entry);
      } catch (error) {
        if (manager.quarantined?.(entry)) runtime = undefined;
        if (onError !== undefined) {
          onError(entry, error);
        } else {
          throw error;
        }
      } finally {
        runtime?.release();
        writer?.release();
      }
    }
    return loaded;
  }

  private checkedEntry(entryFile: string, source: PluginManifest['source']): string {
    // `remote` 默认拒绝加载（需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` 显式放行）；**缺失/损坏的
    // source** 按不可信处理但仍在 Worker 中加载——手工放进 pluginsDir 的本地插件通常不写
    // source，直接拒绝会把「本地开发插件」一并打死（2026-10-21 口径修正）。
    if (source === 'remote' && !this.remoteAllowed) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT,
        `远程插件默认不加载（需 Worker 进程隔离）；如确需加载请设 ATTESTKERN_ALLOW_REMOTE_PLUGINS=1`,
      );
    }
    return entryFile;
  }
}
