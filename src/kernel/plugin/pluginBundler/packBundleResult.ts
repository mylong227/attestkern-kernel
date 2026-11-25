import type { BundleManifest } from "./bundleManifest.ts";

/**
 * @beta
 * 打包结果。
 */
export interface PackBundleResult {
  readonly path: string;
  readonly manifest: BundleManifest;
}
