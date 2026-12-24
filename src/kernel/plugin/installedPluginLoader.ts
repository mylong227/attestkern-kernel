import { join } from 'node:path';
import type { Plugin } from '../../contracts/ports/plugin/plugin.ts';
import type { PluginManifest } from './manifest.ts';
import type { PluginManager } from './pluginManager.ts';
import { pluginFiles, type PluginFiles } from './pluginFiles.ts';
import { PluginRegistry } from './pluginRegistry.ts';
import { log } from '../util/api/logging.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { pluginHost, type PluginHost } from './pluginHost.ts';
import { PluginWorkerMetrics } from './worker/pluginWorkerMetrics.ts';
import { PluginWorkerCounters } from './worker/pluginWorkerCounters.ts';
import type { PluginTrustStore } from './pluginTrustStore.ts';

/** 按本次装配的远程策略装载插件。目录、清单原文和信任记录每次重新读取。 */
export class InstalledPluginLoader {
  private readonly metrics = new PluginWorkerCounters(PluginWorkerMetrics);

  public constructor(
    private readonly remoteAllowed: boolean,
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
    } = {},
  ): Promise<string[]> {
    const entries = this.files.entries(pluginsDir);
    if (entries === undefined) {
      options.onMissing?.();
      return [];
    }
    const { only, onError, workspaceRoot, trustHome } = options;
    const allow = only === undefined ? undefined : new Set(only);
    const trustStore = this.host.trustStore(pluginsDir, workspaceRoot, trustHome);
    const loaded: string[] = [];
    const existing = new Set(manager.names());
    for (const entry of entries) {
      if (existing.has(entry)) {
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
      const manifestText = this.files.readManifestText(manifestPath);
      const manifest = this.files.parseManifest(manifestText);
      try {
        const entryFile = this.checkedEntry(manifest.entry ?? 'index.js', manifest.source);
        // 信任判定：默认工作区目录只认宿主安装记录；运维托管目录认可清单自述 bundled/local。
        const trust = this.hostTrustOf(entry, { source: manifest.source, text: manifestText ?? '' }, trustStore);
        if (trustStore !== undefined && !trust.trusted) {
          log.warn('plugin.load.untrusted_source', {
            plugin: entry,
            isolation: 'worker',
            reason: trust.reason,
          });
        }
        const plugin: Plugin = trust.trusted
          ? await this.host.importPlugin(join(dir, entryFile))
          : this.host.createWorker({
              // 2026-11-12 审计 P2（M52）：manifest.name 是不可信 JSON——不过 safeName 白名单
              // 就进 plugin-store 路径（`../` 逃逸）；安装路径已有 safeName，此处对齐。
              name: PluginRegistry.sanitizeName(manifest.name ?? entry),
              entryPath: join(dir, entryFile),
              ...(manifest.version !== undefined ? { version: manifest.version } : {}),
              ...(manifest.permissions !== undefined ? { permissions: manifest.permissions } : {}),
              ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
            }, this.metrics);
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

  private checkedEntry(entryFile: string, source: PluginManifest['source']): string {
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
    if (source === 'remote' && !this.remoteAllowed) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT,
        `远程插件默认不加载（需 Worker 进程隔离）；如确需加载请设 ATTESTKERN_ALLOW_REMOTE_PLUGINS=1`,
      );
    }
    return entryFile;
  }

  /**
   * 该插件是否可在**宿主进程内** import。
   *
   * - 运维托管目录：清单自述 bundled/local 即可（既有本地开发口径）。
   * - 默认工作区目录：只认宿主安装记录（记录命中 + 摘要一致 + 安装来源为 bundled/local）。
   *   记录缺失/损坏/摘要不符/来源为 remote ⇒ 不可信（由调用方转 Worker 并留日志）。
   * @param name 安装目录名（记录键）。
   * @param manifest 磁盘清单自述来源及原文。
   * @param store 信任记录（运维托管目录为 undefined）。
   * @returns 是否可信 + 不可信原因。
   */
  private hostTrustOf(
    name: string,
    manifest: { readonly source: PluginManifest['source']; readonly text: string },
    store: Pick<PluginTrustStore, 'decide'> | undefined,
  ): { readonly trusted: boolean; readonly reason?: string | undefined } {
    if (store === undefined) {
      return { trusted: manifest.source === 'bundled' || manifest.source === 'local' };
    }
    const decision = store.decide(name, manifest.text);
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
