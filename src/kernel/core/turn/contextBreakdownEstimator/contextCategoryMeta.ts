import type { ContextCategoryKey } from "../../../../contracts/ports/model/model.ts";

/** 分类元数据（键 → 展示名）。 */
export interface ContextCategoryMeta {
  readonly key: ContextCategoryKey;
  readonly label: string;
}
