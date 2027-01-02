import type { ModelCapabilityAxis } from './modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from './modelCapabilityCell.ts';
import type { ModelCapabilityKey } from './modelCapabilityKey.ts';

/** 解析后的矩阵行：每个轴都有一格，缺证据即 `unknown`。 */
export interface ModelCapabilityRow {
  readonly key: ModelCapabilityKey;
  readonly cells: Readonly<Record<ModelCapabilityAxis, ModelCapabilityCell>>;
}
