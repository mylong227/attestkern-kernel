
/** 采样候选帧（源序号 + 时间轴位置）。 */
export interface FrameCandidate {
  /** 源中的帧序号（GIF 为块序号；视频由外部工具按顺序编号，此处不使用）。 */
  readonly sourceIndex: number;
  /** 该帧起始时间（毫秒）。 */
  readonly timestampMs: number;
  /** 该帧显示时长（毫秒）；未知为 `undefined`。 */
  readonly delayMs: number | undefined;
}
