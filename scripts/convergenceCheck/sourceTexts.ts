
/** 源码文本缓存（同一 root 只读一次；避免每个指标重复 walk）。 */
export interface SourceTexts {
  readonly files: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
}
