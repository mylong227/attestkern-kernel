
/** 待编码的帧（像素已在手，尚未编码）。 */
export interface EncodableFrame {
  /** 源帧序号。 */
  readonly sourceIndex: number;
  /** 起始时间（毫秒）。 */
  readonly timestampMs: number;
  /** 显示时长（毫秒）；未知为 `undefined`。 */
  readonly durationMs: number | undefined;
  /** 画布像素（RGBA）。 */
  readonly rgba: Uint8Array;
  /** 宽度。 */
  readonly width: number;
  /** 高度。 */
  readonly height: number;
}
