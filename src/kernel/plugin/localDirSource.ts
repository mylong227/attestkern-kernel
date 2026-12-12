import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Manifest, type PluginDescriptor, type PluginManifest } from './manifest.ts';
import { RegistrySourcesShared, type RegistrySource } from './registrySourcesShared.ts';
import { log } from '../util/logger.ts';

/**
 * @beta
 * 已安装插件源：扫描 pluginsDir 下各子目录的 attestkern.plugin.json。
 */
export class LocalDirSource implements RegistrySource {
  /** 源类型：本地已安装目录（local），扫描 pluginsDir 实时得出。 */
  public readonly kind = 'local' as const;

  /**
   * @param dir 本地插件目录（扫描其下的插件清单）
   */
  public constructor(private readonly dir: string) {}

  /**
   * 扫描 pluginsDir 下各子目录的 attestkern.plugin.json 并按查询过滤；目录不存在或子目录
   * 缺清单的条目直接跳过（与其他源不同：逐条读盘，结果反映当前已安装状态）。
   *
   * **逐条目容错**（R4/p05-5）：清单存在但内容坏（非 JSON / 非对象 / 缺可用 name）时
   * `log.warn` + 跳过该条，**不抛**——否则 `PluginRegistry.search`（Promise.all）会让
   * `plugin list` / `bundle pack` / `applyProfile` 全线失败，且报的是 `Unexpected token`，
   * 不指向哪份清单坏了。与 `PluginLoader.readManifest` 同一容错口径。
   * @param query 查询子串（按名称/描述大小写不敏感匹配；undefined = 返回全量）
   * @returns 命中的已安装插件描述符（installFrom 为子目录本地路径）
   */
  public async search(query?: string): Promise<PluginDescriptor[]> {
    const out: PluginDescriptor[] = [];
    for (const entry of RegistrySourcesShared.safeReaddir(this.dir)) {
      const manifestPath = join(this.dir, entry, 'attestkern.plugin.json');
      if (!existsSync(manifestPath)) {
        continue;
      }
      const manifest = RegistrySourcesShared.readManifest(manifestPath);
      // 描述符必须有可比较的 name（`manifestMatches`/`search`/`install` 都按名索引）；
      // 坏清单在这里被就地降级为「该条不可用」，不污染其它条目。
      if (!LocalDirSource.isUsable(manifest)) {
        log.warn('plugin.registry.manifest_invalid', { manifest: manifestPath });
        continue;
      }
      if (query !== undefined && !Manifest.manifestMatches(query, manifest)) {
        continue;
      }
      out.push({
        manifest,
        installFrom: { kind: 'path', path: join(this.dir, entry) },
        source: 'local',
      });
    }
    return out;
  }

  /**
   * 按唯一名取已安装插件（内部先全量扫描再按名匹配，不存在返回 undefined）。
   * @param name 插件唯一名
   * @returns 插件描述；不存在为 undefined
   */
  public async get(name: string): Promise<PluginDescriptor | undefined> {
    return (await this.search()).find((d) => d.manifest.name === name);
  }

  /**
   * 清单是否可用（结构上能进描述符）：name 为非空字符串。
   *
   * 只核 name 是刻意的：`version`/`permissions` 等字段缺失由安装/装载期各自的白名单与缺省
   * 口径处理（与 `PluginLoader.readManifest` 返回 `Partial` 后按 `??` 取缺省同型）。
   * @param manifest 容错解析后的清单。
   * @returns 可用为 true。
   */
  private static isUsable(manifest: Partial<PluginManifest>): manifest is PluginManifest {
    return typeof manifest.name === 'string' && manifest.name.trim() !== '';
  }
}
