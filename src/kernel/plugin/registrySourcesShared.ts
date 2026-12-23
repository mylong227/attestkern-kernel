import { log } from '../util/api/logging.ts';
import { RuntimeFlags } from '../core/api/policy.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { PluginManifest } from './manifest.ts';
import { pluginFiles } from './pluginFiles.ts';
import { RegistryTransport } from './registryTransport.ts';

/** 兼容原有加载时机。索引与包共用一次解析的响应上限，传输实例不再读取环境。 */
export const registryTransport = new RegistryTransport(
  RuntimeFlags.intEnv('ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES', 16 * 1024 * 1024, 1, adapterEnvironment.current(), log),
);

/** /runtime 现有 registry 入口。保留宿主传递未绑定回调的用法。 */
export class RegistrySourcesShared {
  public static httpsJson(url: string, timeoutMs?: number): Promise<unknown> {
    return registryTransport.httpsJson(url, timeoutMs);
  }

  public static httpsBuffer(url: string, timeoutMs?: number): Promise<Buffer> {
    return registryTransport.httpsBuffer(url, timeoutMs);
  }

  /**
   * 读取清单正文（不存在/不可读返回 undefined，**不抛**）。
   *
   * 与 {@link readManifest} 分开：装载期信任判定要比对**磁盘原文**摘要，不能只拿解析结果。
   * @param path 清单路径。
   * @returns 原始 UTF-8 文本；读不到为 undefined。
   */
  public static readManifestText(path: string): string | undefined {
    return pluginFiles.readManifestText(path);
  }

  /** 坏 JSON 和非对象清单仍返回空对象。 */
  public static parseManifest(text: string | undefined): Partial<PluginManifest> {
    return pluginFiles.parseManifest(text);
  }

  /**
   * 读取并解析清单文件（源实现共享；容错口径见 {@link parseManifest}）。
   * @param path 清单路径。
   * @returns 清单对象；坏 JSON/非对象/读不到时为空对象。
   */
  public static readManifest(path: string): Partial<PluginManifest> {
    return pluginFiles.readManifest(path);
  }

  /** 安全列目录（不存在返回空）。 */
  public static safeReaddir(dir: string): string[] {
    return pluginFiles.entries(dir) ?? [];
  }

  /** 错误文本。 */
  public static textOf(error: unknown): string {
    return ErrorMessage.of(error);
  }
}
export type { RegistrySource } from "./registrySourcesShared/registrySource.ts";
export type { RemoteDownloader } from "./registrySourcesShared/remoteDownloader.ts";
export type { RemoteFetcher } from "./registrySourcesShared/remoteFetcher.ts";

/**
 * 默认远程 registry 索引地址（R18，PLAN-2026-11-M E8）：**恒空串 = 缺省仅本地源**。
 *
 * 占位域名（registry.attestkern.dev）不可达，缺省构造 RemoteHttpSource 必然打死地址
 * 再优雅降级——改为缺省不装配远程源；真索引由显式 `registryUrl` 选项或
 * `ATTESTKERN_REGISTRY_URL`（ENV 登记名）启用。 */
export const DEFAULT_REGISTRY_URL = '';
