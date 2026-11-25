import type { BundleManifest } from "./bundleManifest.ts";

/**
 * @beta
 * 解包结果。
 */
export interface UnpackBundleResult {
  readonly manifest: BundleManifest;
  readonly installed: string[];
  readonly patchFile: string;
  /** 发布者公钥是否命中调用方信任清单（未声明签名或自签时为 false）。 */
  readonly publisherAnchored: boolean;
}
