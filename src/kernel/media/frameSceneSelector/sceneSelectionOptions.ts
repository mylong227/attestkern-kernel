
/** 场景采样的帧数与间隔约束。 */
export interface SceneSelectionOptions {
  /** 变化比例阈值（0–1）：整帧中「变化像素占比」超过它才算场景切换。 */
  readonly threshold: number;
  /** 最多保留多少帧。 */
  readonly maxFrames: number;
  /** 两个保留帧之间的最小时间间隔（毫秒）：防止一次剧烈运动刷出一串帧。 */
  readonly minGapMs: number;
}
