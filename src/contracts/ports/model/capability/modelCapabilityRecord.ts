import type { ModelCapabilityAxis } from './modelCapabilityAxis.ts';
import type { ModelCapabilityCell } from './modelCapabilityCell.ts';

/**
 * 一条模型版本级证据记录。同一格后登记的记录覆盖先登记的。
 * `model` 精确匹配版本名；只有不连端点的演示适配器允许 `*`（它没有模型版本可言）。
 */
export interface ModelCapabilityRecord {
  readonly adapter: string;
  readonly endpoint: string;
  readonly provider?: string | undefined;
  readonly model: string;
  readonly cells: Readonly<Partial<Record<ModelCapabilityAxis, ModelCapabilityCell>>>;
}
