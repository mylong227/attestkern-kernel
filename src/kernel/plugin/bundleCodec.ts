import { bundleReader, type BundleReader } from './bundleReader.ts';
import type { BundleReadResult } from './bundleCodec/bundleReadResult.ts';

export { BUNDLE_MANIFEST_ENTRY } from './bundleDecoder.ts';
export type { BundleReadResult } from './bundleCodec/bundleReadResult.ts';

/** /runtime 路径接口，供现有宿主同步读包。 */
export class BundleCodec {
  /* v8 ignore next */
  private constructor() {}

  public static readFiles(path: string): BundleReadResult {
    return bundleReader.readFiles(path);
  }

  public static readManifestJson(path: string): ReturnType<BundleReader['readManifestJson']> {
    return bundleReader.readManifestJson(path);
  }
}
