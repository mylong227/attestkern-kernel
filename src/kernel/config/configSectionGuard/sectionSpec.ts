import type { SectionFieldType } from "./sectionFieldType.ts";

/** 段规格：段名 + 字段规格表（允许 key 全集由 `Object.keys(fields)` **派生**——单一来源，防漂移）。 */
export interface SectionSpec {
  /** 段名（错误文案路径前缀，如 `retrievalContext`）。 */
  readonly name: string;
  /** 字段规格表（键即允许 key 全集；review-r6 P2-7：keys 不再单独维护）。 */
  readonly fields: Readonly<Record<string, SectionFieldType>>;
}
