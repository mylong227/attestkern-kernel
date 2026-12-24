import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { BUNDLED_PLUGINS } from './bundledRegistry.ts';
import { Manifest, type PluginDescriptor, type PluginManifest } from './manifest.ts';
import type { PluginRegistryOptions } from "./pluginRegistry/pluginRegistryOptions.ts";
import { registryTransports } from './registryTransportFactory.ts';
import type { RemoteDownloader } from './registrySourcesShared.ts';
import { PluginSignature } from './pluginSignature.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
import { log } from '../util/api/logging.ts';
import {
BundledSource,
DEFAULT_REGISTRY_URL,
FileRegistrySource,
LocalDirSource,
RemoteHttpSource,
type RegistrySource
} from './registrySources.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

export type { PluginRegistryOptions } from "./pluginRegistry/pluginRegistryOptions.ts";
export {
  BundledSource,
  DEFAULT_REGISTRY_URL,
  FileRegistrySource,
  LocalDirSource,
  RegistrySourcesShared,
  RemoteHttpSource,
} from './registrySources.ts';
export type { RegistrySource, RemoteDownloader, RemoteFetcher } from './registrySources.ts';

/**
 * @beta
 * 插件注册表：发现 / 安装 / 移除。
 *
 * 设计要点（对齐 P2）：
 * - 源优先级 local > bundled > remote，同名去重取先到者，本地已安装优先展示。
 * - 安装前校验清单权限全部合法，非法即抛错（fail-closed），绝不静默降级。
 * - 远程不可达时优雅降级为空，保证离线环境 CLI 完全可用。
 */
export class PluginRegistry {
  private readonly sources: readonly RegistrySource[];
  private readonly download: RemoteDownloader;
  private readonly requireSignature: boolean;

  public constructor(public readonly options: PluginRegistryOptions) {
    // registryUrl 缺省时落回「env 覆盖后的默认值」：env > DEFAULT_REGISTRY_URL。
    // 固化回 options，便于调用方与测试核对解析结果（接口字段为 readonly，此处做一次规范化赋值）。
    // R18（PLAN-2026-11-M E8）：缺省 registryUrl 为空 ⇒ **仅本地源**（占位域名不可达，
    // 缺省不再构造必死的 RemoteHttpSource）；显式 registryUrl / ATTESTKERN_REGISTRY_URL 才启用远程。
    const env = adapterEnvironment.current();
    this.requireSignature = PluginSignature.required(env);
    const transport = registryTransports.create(env);
    this.download = options.downloader ?? transport.httpsBuffer;
    const resolvedRegistryUrl = options.registryUrl ?? env[ENV.registryUrl] ?? DEFAULT_REGISTRY_URL;
    (options as { registryUrl: string }).registryUrl = resolvedRegistryUrl;

    this.sources = options.sources ?? [
      new LocalDirSource(options.pluginsDir),
      new BundledSource(
        options.bundledPlugins ?? BUNDLED_PLUGINS,
        options.bundledBaseDir ?? process.cwd(),
      ),
      ...(options.registryFile !== undefined
        ? [new FileRegistrySource(options.registryFile, options.registryBaseDir)]
        : []),
      ...(resolvedRegistryUrl !== '' ? [new RemoteHttpSource(resolvedRegistryUrl, transport.httpsJson)] : []),
    ];
  }

  /** 跨源搜索（去重，源顺序即优先级）。 */
  public async search(query?: string): Promise<PluginDescriptor[]> {
    const batches = await Promise.all(this.sources.map((source) => source.search(query)));
    const seen = new Set<string>();
    const out: PluginDescriptor[] = [];
    for (const batch of batches) {
      for (const descriptor of batch) {
        if (seen.has(descriptor.manifest.name)) {
          continue;
        }
        seen.add(descriptor.manifest.name);
        out.push(descriptor);
      }
    }
    return out;
  }

  /** 已安装插件清单（仅本地目录）。 */
  public async list(): Promise<PluginManifest[]> {
    if (!existsSync(this.options.pluginsDir)) {
      return [];
    }
    return new LocalDirSource(this.options.pluginsDir)
      .search()
      .then((descriptors) => descriptors.map((d) => d.manifest));
  }

  /** 按名取首个匹配（源顺序即优先级）。 */
  public async get(name: string): Promise<PluginDescriptor | undefined> {
    for (const source of this.sources) {
      const descriptor = await source.get(name);
      if (descriptor !== undefined) {
        return descriptor;
      }
    }
    return undefined;
  }

  /**
   * 安装插件：复制（本地/打包）或下载（远程）到 pluginsDir/<name>，
   * 并落盘权威清单 attestkern.plugin.json。权限非法直接抛错，不落盘半成品。
   */
  public async install(name: string): Promise<PluginManifest> {
    const descriptor = await this.get(name);
    if (descriptor === undefined) {
      throw new AttestError(ErrorCode.NOT_FOUND, `未找到插件: ${String(name)}（用 plugin search 查看可用项）`);
    }
    // R4/p05-4：来源自述可搜到但发布物缺失（内置插件目录未随本仓/本包提供）⇒ 在动手前给出
    // 可行动原因，而不是复制到一半抛裸 ENOENT。来源实现负责把「不可安装」标在描述符上。
    if (descriptor.available === false) {
      throw new AttestError(
        ErrorCode.NOT_FOUND,
        `插件 "${String(name)}" 不可安装：${descriptor.unavailableReason ?? '发布物缺失'}`,
      );
    }
    // 先校验权限，非法即中止（fail-closed），避免落盘半成品。
    Manifest.validateManifestPermissions(descriptor.manifest);
    // 2026-10-21：清单带 Ed25519 签名就必须验（此前只写不验，远程包被篡改也照装）。
    // 验签在**写权威清单之前**：安装器会把 source 改写成安装来源，改写后 canonical 内容已变。
    PluginSignature.assert(descriptor.manifest);
    const signature = (descriptor.manifest as { signatureEd25519?: unknown }).signatureEd25519;
    if (
      (this.requireSignature || adapterEnvironment.scopedValue(ENV.pluginRequireSignature) === '1') &&
      descriptor.source === 'remote' &&
      (typeof signature !== 'string' || signature === '')
    ) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `远程插件 "${String(descriptor.manifest.name)}" 未带 Ed25519 签名，已拒绝安装` +
          `（ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE=1 强制签名档）`,
      );
    }

    // 清单来自远程源（可被篡改）：name/entry 直接拼路径 ⇒ 必须先过白名单，否则可写到
    // pluginsDir 之外（`name: ../evil` 或 `entry: ../../x`）。
    const pluginName = PluginRegistry.safeName(descriptor.manifest.name);
    const target = join(this.options.pluginsDir, pluginName);
    if (descriptor.installFrom.kind === 'path') {
      const source = descriptor.installFrom.path;
      if (!existsSync(source)) {
        throw new AttestError(ErrorCode.NOT_FOUND, `插件源目录不存在: ${String(source)}`);
      }
      PluginRegistry.copyDirRecursive(source, target);
    } else {
      const buffer = await this.download(descriptor.installFrom.url);
      const entryRel = PluginRegistry.safeEntry(descriptor.manifest.entry ?? 'index.js');
      const entryPath = join(target, entryRel);
      mkdirSync(dirname(entryPath), { recursive: true });
      writeFileSync(entryPath, buffer);
    }
    // 来源必须以**安装器判定**为准写进权威清单：运行期加载器据此决定是否进 Worker 沙箱。
    // 若沿用清单自带字段，远程包只要不写 source 就能被当成本地可信插件（审查 P1-1）。
    // R4/p02-2：同一判定还必须写进**宿主侧**信任记录——磁盘清单在默认工作区目录里可被
    // `write_file` 改写，装载期只信「记录存在且摘要一致」的来源（本方法即记录唯一写入点）。
    const authoritativeManifest: PluginManifest = { ...descriptor.manifest, source: descriptor.source };
    const manifestText = JSON.stringify(authoritativeManifest, null, 2);
    writeFileSync(join(target, 'attestkern.plugin.json'), manifestText, 'utf8');
    this.ensureEsmMarker(target);
    this.writeTrustRecord(pluginName, descriptor.source, manifestText);
    return descriptor.manifest;
  }

  /**
   * 写宿主信任记录（name → 安装来源 + 清单摘要）。
   *
   * 写失败只告警不失败：安装已完成，记录缺失的后果是「下次装载按不可信（Worker）处理」——
   * 把它报成安装失败会产生半安装，更难恢复。
   * @param name 安装目录名。
   * @param source 安装器判定的来源。
   * @param manifestText 已写盘的权威清单原文。
   * @returns 无返回值。
   */
  private writeTrustRecord(
    name: string,
    source: PluginDescriptor['source'],
    manifestText: string,
  ): void {
    const result = new PluginTrustStore(this.options.home).record(name, source, manifestText);
    for (const warning of result.warnings) {
      log.warn('plugin.trust.record_failed', { plugin: name, warning });
    }
  }

  /**
   * 确保插件目录按 ESM 解析。
   *
   * 安装目录通常没有 package.json，Node 会按 CommonJS 解析 .js，
   * 导致 `export default` 语法报错；补一个 {"type":"module"} 标记即可。
   * 源目录若自带 package.json 则原样保留，不覆盖其配置。
   
   * @returns 无返回值。
   */
  private ensureEsmMarker(dir: string): void {
    const markerPath = join(dir, 'package.json');
    if (existsSync(markerPath)) {
      return;
    }
    writeFileSync(markerPath, `${JSON.stringify({ type: 'module' }, null, 2)}\n`, 'utf8');
  }

  /** 移除已安装插件。isLoaded 返回 true 时拒绝移除，避免破坏运行中的实例。
   * @returns 无返回值。
   */
  public async remove(name: string, isLoaded?: (name: string) => boolean): Promise<void> {
    if (isLoaded?.(name) === true) {
      throw new AttestError(ErrorCode.CONFLICT, `插件 "${String(name)}" 当前已加载，请先卸载再移除`);
    }
    const target = join(this.options.pluginsDir, PluginRegistry.safeName(name));
    if (!existsSync(target)) {
      throw new AttestError(ErrorCode.NOT_FOUND, `未安装插件: ${String(name)}`);
    }
    rmSync(target, { recursive: true, force: true });
  }

  /**
   * 插件名白名单：只允许字母数字开头、字母数字/点/下划线/连字符，最长 64。
   * @param name 清单或调用方给的名字
   * @returns 原名（合法时）
   */
  private static safeName(name: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(name)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `插件名非法（拒绝路径穿越）: ${String(JSON.stringify(name))}`);
    }
    return name;
  }

  /**
   * 插件名清洗（公开版）：非法名回退到目录名形态的安全串——供 manifest.name 等
   * 不可信输入进路径前做白名单收口（2026-11-12 审计 P2：`../` 逃逸 plugin-store）。
   * @param name 不可信名字。
   * @returns 合法名；非法时回退 `plugin`（中性占位，不抛）。
   */
  public static sanitizeName(name: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(name)) {
      return 'plugin';
    }
    return name;
  }

  /**
   * 安装入口相对路径白名单：拒绝绝对路径、反斜杠与 `..`/`.` 段。
   * @param entry 清单 entry 字段
   * @returns 规范化后的相对路径
   */
  private static safeEntry(entry: string): string {
    if (entry === '' || isAbsolute(entry) || entry.includes('\\')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `插件入口非法（拒绝路径穿越）: ${String(JSON.stringify(entry))}`);
    }
    const parts = entry.split('/');
    if (parts.some((part) => part === '' || part === '.' || part === '..')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `插件入口非法（拒绝路径穿越）: ${String(JSON.stringify(entry))}`);
    }
    return parts.join('/');
  }

  /**
   * copyDirRecursive — module-level helper moved into PluginRegistry.
   * @param {string} source - source
   * @param {string} target - target
   * @returns {void} - result
   */
  public static copyDirRecursive(source: string, target: string): void {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const sourcePath = join(source, entry.name);
      const targetPath = join(target, entry.name);
      if (entry.isDirectory()) {
        PluginRegistry.copyDirRecursive(sourcePath, targetPath);
      } else {
        copyFileSync(sourcePath, targetPath);
      }
    }
  }
}
