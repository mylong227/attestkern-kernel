import type { BundlePluginFileDigest } from "./bundlePluginFileDigest.ts";
export type { BundlePluginFileDigest } from "./bundlePluginFileDigest.ts";

/**
 * Bundle 发布单元（G-E 5.2/5.3，可 patch 插件叠层 + 发布单元）。
 *
 * 一个 bundle = 命名插件集 + 补丁层（config 覆盖）+ 可选 HMAC 签名，打包为自包含 `.ohb`
 * （store 方法 zip）。`packBundle` 把 profile 的插件目录与清单封进 zip；`unpackBundle`
 * 还原插件到 pluginsDir 并写入补丁层，供运行时配置合并。
 */

/**
 * @beta
 * 插件引用（打包时记录来源，解包时据此还原/回源）。
 */
export interface BundlePluginRef {
  readonly name: string;
  readonly from: 'bundled' | 'path';
  readonly localPath?: string;
  /**
   * 载荷文件摘要（2026-12-12 CR2 H1）：在签名覆盖的清单里，解包方据此拒绝任何
   * 未声明或内容被替换的载荷文件——否则签名只保护清单本身，追加一个 `index.js` 即可执行代码。
   */
  readonly files?: readonly BundlePluginFileDigest[];
}
