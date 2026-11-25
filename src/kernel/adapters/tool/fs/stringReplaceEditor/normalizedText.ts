
/** 归一化后的文本及其到原文的下标映射。 */
export interface NormalizedText {
  /** 归一化后的文本。 */
  readonly text: string;
  /** 归一化后第 i 个字符在原文中的下标（长度与 `text` 相同）。 */
  readonly map: readonly number[];
}
