import type { LongHorizonFeature } from '../longHorizonProtocol/longHorizonFeature.ts';

/** `features.json` 的落盘形态（内部使用，读侧容错）。 */
export interface FeaturesFile {
  readonly schemaVersion: number;
  readonly slug: string;
  readonly title: string;
  readonly verifyCommand: string | undefined;
  readonly createdAt: string;
  readonly features: readonly LongHorizonFeature[];
}
