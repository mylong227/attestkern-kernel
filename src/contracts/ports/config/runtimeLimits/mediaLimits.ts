
/** 媒体抽帧限额（`limits.media`）。 */
export interface MediaLimits {
  /** 媒体进程（ffmpeg/ffprobe）并发上限；裸 spawn 无上限，多 agent 并发抽视频会拉满 CPU。 */
  readonly processConcurrency: number;
}
