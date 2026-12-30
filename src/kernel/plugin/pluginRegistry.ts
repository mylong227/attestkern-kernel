import { existsSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { PluginUpgradeApproval } from '../../contracts/ports/plugin/pluginUpgradeApproval.ts';
import type { PluginUpgradePreview } from '../../contracts/ports/plugin/pluginUpgradePreview.ts';
import type { PluginCandidate } from './pluginCandidate.ts';
import type { PluginManager } from './pluginManager.ts';
import { PluginDeadline } from './pluginDeadline.ts';
import { PluginArtifacts } from './pluginArtifacts.ts';
import { PluginReleaseStore } from './pluginReleaseStore.ts';
import { PluginUpgrade } from './pluginUpgrade.ts';
import { InstalledPluginLoader } from './installedPluginLoader.ts';
import { PluginLoader } from './pluginLoader.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { BUNDLED_PLUGINS } from './bundledRegistry.ts';
import { Manifest, type PluginDescriptor, type PluginManifest } from './manifest.ts';
import type { PluginRegistryOptions } from "./pluginRegistry/pluginRegistryOptions.ts";
import { registryTransports } from './registryTransportFactory.ts';
import type { RemoteDownloader } from './registrySourcesShared.ts';
import { PluginSignature } from './pluginSignature.ts';
import { PluginTrustStore } from './pluginTrustStore.ts';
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
  private readonly store: PluginReleaseStore;
  private readonly upgrades: PluginUpgrade;

  public constructor(
    public readonly options: PluginRegistryOptions,
    public readonly loader = new InstalledPluginLoader(PluginLoader.remotePluginsAllowed()),
  ) {
    this.store = new PluginReleaseStore(options);
    this.upgrades = new PluginUpgrade(this.store, loader, options);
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
  public async install(name: string, manager?: PluginManager, onProfileInstall?: (id: string) => void): Promise<PluginManifest> {
    const candidate = await this.prepare(name, false);
    manager?.assertAllowed(candidate.manifest);
    if ((!manager || onProfileInstall) && candidate.identity.permissions.length > 0) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '声明权限的插件须由宿主显式授权并单独安装');
    }
    const writer = await this.store.lease(name, 'write');
    try {
      if (this.store.pending().includes(name)) throw new AttestError(ErrorCode.CONFLICT, '安装状态待恢复，禁止覆盖');
      const current = this.store.current(name);
      if (existsSync(this.store.directory(name))) {
        if (current?.artifact !== candidate.identity.artifact) {
          throw new AttestError(ErrorCode.CONFLICT, '已安装插件内容变化，必须预览并批准升级');
        }
        this.store.verified(name, current);
      } else {
        if (current) throw new AttestError(ErrorCode.CONFLICT, '安装状态待恢复，禁止覆盖');
        const runtime = await this.store.lease(name, 'runtime');
        try {
          writer.guard();
          const id = randomUUID();
          this.store.install(name, {
            ...candidate.identity, id, approvalDigest: candidate.identity.artifact,
            policyDigest: PluginTrustStore.digestOf(this.options.policyRef ?? ''),
          }, candidate.files);
          onProfileInstall?.(id);
        } finally {
          runtime.release();
        }
      }
      return candidate.manifest;
    } finally {
      writer.release();
    }
  }

  /** 只准备并描述候选，不执行其代码，也不改动当前目录。 */
  public async previewUpgrade(name: string, manager: PluginManager, signal?: AbortSignal): Promise<PluginUpgradePreview> {
    return this.upgrades.preview(await this.prepare(name, true, signal), manager);
  }

  /** 在获取写锁后重算批准绑定，拒绝同名同版换包。 */
  public async upgrade(name: string, manager: PluginManager, approval: PluginUpgradeApproval): Promise<PluginUpgradePreview> {
    return this.upgrades.apply(await this.prepare(name, true), manager, approval);
  }

  private async prepare(name: string, upgrading: boolean, signal?: AbortSignal): Promise<PluginCandidate> {
    Manifest.safeName(name);
    signal?.throwIfAborted();
    const timeout = new PluginDeadline(signal);
    let descriptor: PluginDescriptor | undefined;
    for (const source of this.sources) {
      if (source instanceof LocalDirSource && this.options.sources === undefined) continue;
      const found = await timeout.wait(source.get(name));
      if (found !== undefined) {
        descriptor = structuredClone(found);
        break;
      }
    }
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
    const manifest = descriptor.manifest;
    if (Manifest.safeName(manifest.name) !== name) throw new AttestError(ErrorCode.CONFLICT, '来源返回的插件名不符');
    if (upgrading) Manifest.checkFields(manifest);
    else Manifest.check(manifest, this.options.requireCompatibility);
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

    const entry = Manifest.safeEntry(manifest.entry ?? 'index.js');
    const source = descriptor.source;
    const origin = descriptor.installFrom;
    if (origin.kind === 'path' && !existsSync(origin.path)) {
      throw new AttestError(ErrorCode.NOT_FOUND, '插件源目录不存在');
    }
    const files = origin.kind === 'path'
      ? this.store.artifacts.read(origin.path, signal)
      : new Map([[entry, await timeout.wait(this.download(origin.url))]]);
    if (entry === PluginArtifacts.MANIFEST || !files.has(entry)) {
      throw new AttestError(ErrorCode.NOT_FOUND, '插件入口文件缺失或与清单冲突');
    }
    files.set(PluginArtifacts.MANIFEST, Buffer.from(JSON.stringify({ ...manifest, source }, null, 2)));
    if (!files.has('package.json')) files.set('package.json', Buffer.from('{"type":"module"}\n'));
    const artifact = this.store.artifacts.digest(files);
    return {
      files, manifest,
      identity: {
        version: manifest.version, source, entry, artifact,
        permissions: manifest.permissions ?? [], dataVersion: manifest.dataVersion ?? 'legacy',
        signature: signature ? 'verified' : 'unsigned',
      },
    };
  }

  /** 移除已安装插件。isLoaded 返回 true 时拒绝移除，避免破坏运行中的实例。
   * @returns 无返回值。
   */
  public async remove(name: string, isLoaded?: (name: string) => boolean, expectedRelease?: string): Promise<void> {
    if (isLoaded?.(name) === true) {
      throw new AttestError(ErrorCode.CONFLICT, `插件 "${String(name)}" 当前已加载，请先卸载再移除`);
    }
    const target = this.store.directory(name);
    if (!existsSync(target)) {
      throw new AttestError(ErrorCode.NOT_FOUND, `未安装插件: ${String(name)}`);
    }
    const writer = await this.store.lease(name, 'write');
    try {
      const runtime = await this.store.lease(name, 'runtime');
      try {
        if (expectedRelease && (this.store.pending().includes(name) || this.store.current(name)?.id !== expectedRelease)) {
          throw new AttestError(ErrorCode.CONFLICT, '组合安装的插件代次已变更，拒绝删除');
        }
        this.store.recover(name);
        this.store.current(name);
        if (!this.store.trust.revoke(name)) throw new AttestError(ErrorCode.CONFLICT, '插件信任记录撤销失败');
        rmSync(target, { recursive: true, force: true });
        this.store.forget(name);
      } finally {
        runtime.release();
      }
    } finally {
      writer.release();
    }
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

}
