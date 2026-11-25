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
}
