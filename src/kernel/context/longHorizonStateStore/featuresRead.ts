import type { FeaturesFile } from "./featuresFile.ts";

/** 读 `features.json` 的原始结果。 */
export interface FeaturesRead {
  readonly exists: boolean;
  readonly corrupt: boolean;
  readonly data: FeaturesFile | undefined;
}
