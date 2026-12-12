import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Manifest, type PluginDescriptor } from './manifest.ts';
import { type BundledPlugin } from './bundledRegistry.ts';
import type { RegistrySource } from './registrySourcesShared.ts';

/**
 * @beta
 * 打包内置源：仓库自带示范插件，离线可用。
 *
 * R4/p05-4：描述符**必须**核对 `localPath` 是否存在。此前 `BUNDLED_PLUGINS` 的四个条目都指向
 * 从未入库的 `examples/plugins/*`，于是 `plugin search` 把它们列成「仓库内置、离线可用」，
 * `install` 到 `PluginRegistry` 才抛 `NOT_FOUND 插件源目录不存在`，`bundle pack` 更会抛裸
 * ENOENT。此处按存在性降级为**不可安装（带原因）**：条目仍可见（不凭空消失），
 * `install`/`bundle pack` 以可行动原因失败。
 */
export class BundledSource implements RegistrySource {
  /** 源类型：打包内置（bundled），随仓库分发、离线可用。 */
  public readonly kind = 'bundled' as const;

  /** @param plugins 打包清单 @param baseDir localPath 的解析基准（通常仓库根） */
  public constructor(
    private readonly plugins: readonly BundledPlugin[],
    private readonly baseDir: string,
  ) {}

  /**
   * 按查询过滤内置插件（数据来自构造时注入的打包清单；仅 localPath 做一次存在性探测）。
   * @param query 查询子串（按名称/描述大小写不敏感匹配；undefined = 返回全量）
   * @returns 命中的插件描述符列表（缺失目录的条目带 `available:false` + 原因）
   */
  public async search(query?: string): Promise<PluginDescriptor[]> {
    const all = this.descriptors();
    return query === undefined
      ? all
      : all.filter((d) => Manifest.manifestMatches(query, d.manifest));
  }

  /** 按唯一名取内置插件描述符（不存在返回 undefined）。 */
  public async get(name: string): Promise<PluginDescriptor | undefined> {
    return this.descriptors().find((d) => d.manifest.name === name);
  }

  /** 构造描述符：优先本地路径（核对存在性），其次下载地址。 */
  private descriptors(): PluginDescriptor[] {
    const out: PluginDescriptor[] = [];
    for (const plugin of this.plugins) {
      const { localPath, downloadUrl, ...manifest } = plugin;
      if (localPath !== undefined) {
        const path = resolve(this.baseDir, localPath);
        const available = existsSync(path);
        out.push({
          manifest,
          installFrom: { kind: 'path', path },
          source: 'bundled',
          ...(available
            ? {}
            : {
                available: false,
                unavailableReason:
                  `内置插件目录不存在: ${path}（发布物未随本仓/本包提供 ${localPath}）`,
              }),
        });
        continue;
      }
      if (downloadUrl !== undefined) {
        out.push({ manifest, installFrom: { kind: 'url', url: downloadUrl }, source: 'bundled' });
      }
    }
    return out;
  }
}
