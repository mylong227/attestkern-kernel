
/** 被场景采样选中的帧（含像素，供上层编码）。 */
export interface SceneSelectedFrame {
  /** 源帧序号。 */
  readonly sourceIndex: number;
  /** 起始时间（毫秒）。 */
  readonly timestampMs: number;
  /** 显示时长（毫秒）；未知为 `undefined`。 */
  readonly delayMs: number | undefined;
  /** 画布像素（RGBA）。 */
  readonly rgba: Uint8Array;
  /** 宽度。 */
  readonly width: number;
  /** 高度。 */
  readonly height: number;
}
