
/** 编码结果。 */
export interface FrameEncodeOutcome {
  /** 是否成功产出可交付的帧。 */
  readonly ok: boolean;
  /** 成功时的 PNG 字节。 */
  readonly bytes: Buffer | undefined;
  /** 编码后宽度。 */
  readonly width: number;
  /** 编码后高度。 */
  readonly height: number;
  /** 是否发生了缩小（用于如实告知模型「已降采样」）。 */
  readonly shrunk: boolean;
  /** 失败原因（`ok:false` 时必有值）。 */
  readonly reason: string | undefined;
}
