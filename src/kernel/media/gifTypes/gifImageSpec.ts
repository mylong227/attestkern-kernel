import type { GifDisposalMethod } from './gifDisposalMethod.ts';
import type { GifColorTableRef } from "./gifColorTableRef.ts";

/**
 * 一帧图像块的完整描述（图形控制扩展的值已合并进来——GIF 语义上它作用于**下一个**图像块）。
 */
export interface GifImageSpec {
  /** 相对逻辑屏的左边距。 */
  readonly left: number;
  /** 相对逻辑屏的上边距。 */
  readonly top: number;
  /** 图像宽度。 */
  readonly width: number;
  /** 图像高度。 */
  readonly height: number;
  /** 是否隔行存储（须按 4 遍重排为逐行）。 */
  readonly interlaced: boolean;
  /** 局部颜色表（缺省时用全局表）。 */
  readonly localColorTable: GifColorTableRef | undefined;
  /** 透明色索引（`undefined`＝无透明）。 */
  readonly transparentIndex: number | undefined;
  /** 生效的处置方式。 */
  readonly disposal: GifDisposalMethod;
  /** 帧延迟（毫秒，已按浏览器语义归一化）。 */
  readonly delayMs: number;
  /** LZW 最小码长（图像数据首字节）。 */
  readonly minCodeSize: number;
  /** 已拼接的图像数据子块（仍为 LZW 压缩态）。 */
  readonly data: Buffer;
}
