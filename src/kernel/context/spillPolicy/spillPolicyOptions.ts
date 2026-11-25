
/**
 * @beta
 * 外溢策略参数。
 */
export interface SpillPolicyOptions {
  /** 输出 UTF-8 字节数超过此值则外溢。 */
  readonly maxInlineBytes: number;
  /** 预览保留的字节数。 */
  readonly previewBytes: number;
}
