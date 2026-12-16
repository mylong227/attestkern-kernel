import type { EffectAmbiguity } from './effectAmbiguity.ts';
import type { RecoveryUnit } from './recoveryUnit.ts';
import type { VersionContract } from './versionContract.ts';

/** Durable 恢复判定输入：一个待恢复单元 + 其 effect 歧义 + 版本契约。 */
export interface DurableResumeRequest {
  readonly unit: RecoveryUnit;
  readonly effects: readonly EffectAmbiguity[];
  readonly version: VersionContract;
}
