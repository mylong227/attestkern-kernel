import type { DerElement } from "../derElement.ts";

/** 单个元素的解析结果：元素本身 + 下一个元素的起始偏移。 */
export interface DerParseResult {
  readonly element: DerElement;
  readonly next: number;
}
