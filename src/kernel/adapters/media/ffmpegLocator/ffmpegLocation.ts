
/** 定位结果。 */
export interface FfmpegLocation {
  /** ffmpeg 可执行文件路径；不可用时为 `undefined`。 */
  readonly ffmpegPath: string | undefined;
  /** ffprobe 可执行文件路径；不可用时为 `undefined`（探测会退化到 stderr 兜底）。 */
  readonly ffprobePath: string | undefined;
  /** ffmpeg 版本号（如 `7.1`）；未定位到时为 `undefined`。 */
  readonly version: string | undefined;
  /** 人类可读的定位说明（**无论成功失败都有值**，失败时即「为什么不可用 + 怎么办」）。 */
  readonly reason: string;
}
