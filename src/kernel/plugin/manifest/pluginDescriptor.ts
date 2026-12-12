import type { PluginManifest } from "../../../contracts/ports/plugin/pluginManifest.ts";

/**
 * @beta
 * registry 内流通的插件描述符。
 */
export interface PluginDescriptor {
  readonly manifest: PluginManifest;
  /** 安装来源：本地路径或远程下载 URL。 */
  readonly installFrom:
    | { readonly kind: 'path'; readonly path: string }
    | { readonly kind: 'url'; readonly url: string };
  /** 来源类型。 */
  readonly source: 'bundled' | 'local' | 'remote';
  /**
   * 是否可安装（可选，缺省 true）。
   *
   * 来源实现探测到发布物缺失（如 `BUNDLED_PLUGINS` 指向不存在的示例插件目录）时置 false，
   * 并给出 {@link unavailableReason}：条目仍可在 `plugin search` 里被看见（不凭空消失），
   * 但 `install` / `bundle pack` 必须以**可行动原因**失败，而不是抛裸 ENOENT（R4/p05-4）。
   */
  readonly available?: boolean;
  /** 不可安装原因（`available === false` 时给出；人读、可行动）。 */
  readonly unavailableReason?: string;
}
