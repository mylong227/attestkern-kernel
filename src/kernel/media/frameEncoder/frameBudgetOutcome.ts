import type { MediaFrame } from '../../../contracts/ports/media/mediaTypes/mediaFrame.ts';

/** 总字节预算裁剪的结果。 */
export interface FrameBudgetOutcome {
  /** 裁剪后保留的帧（按原顺序）。 */
  readonly frames: readonly MediaFrame[];
  /** 被丢弃的帧数（0 表示未裁剪）。 */
  readonly dropped: number;
}
