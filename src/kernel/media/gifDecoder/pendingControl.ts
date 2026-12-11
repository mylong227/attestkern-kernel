import type { GifDisposalMethod } from '../gifTypes/gifDisposalMethod.ts';

/** 图形控制扩展携带的、作用于**下一个**图像块的帧属性。 */
export interface PendingControl {
  /** 归一化后的帧延迟（毫秒）。 */
  readonly delayMs: number;
  /** 处置方式。 */
  readonly disposal: GifDisposalMethod;
  /** 透明索引（`undefined`＝该帧无透明）。 */
  readonly transparentIndex: number | undefined;
}
