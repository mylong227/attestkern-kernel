/**
 * Bundle 补丁目录中的一个 JSON 补丁文件（端口层，纯值）。
 *
 * 由 {@link BundlePatchReader} 从工作区的 `.attestkern/bundle-patches/` 读出，
 * 交给纯逻辑归一化——这样文件读取（fs）与配置校验（纯）分离，
 * 校验侧不再直接 import `node:fs`（方案 §9.4 阶段 2 第 1 项）。
 */

/** 已读出的补丁文件：文件名用于告警定位，text 为已去 BOM 的原始 JSON 文本。 */
export interface BundlePatchFile {
  readonly name: string;
  readonly text: string;
}
