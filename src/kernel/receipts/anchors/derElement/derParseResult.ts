/** 单个元素的解析结果：元素本身 + 下一个元素的起始偏移。 */
export interface DerParseResult<T> {
  readonly element: T;
  readonly next: number;
}
