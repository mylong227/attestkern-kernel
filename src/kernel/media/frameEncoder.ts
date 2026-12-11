import type { FrameEncodeOutcome } from "./frameEncoder/frameEncodeOutcome.ts";
import { PngEncoder } from './pngEncoder.ts';
import { RasterScaler } from './rasterScaler.ts';
import type { RasterImage } from './rasterTypes/rasterImage.ts';

/** 单帧缩放的最小长边：再小就已经看不清内容，宁可丢弃并如实告知。 */
const MIN_DIMENSION = 96;

/** 缩放重试上限：每次乘 {@link SHRINK_RATIO}，6 次可把 1024 长边降到约 180。 */
const MAX_SHRINK_ATTEMPTS = 6;

/** 单次缩放比例。 */
const SHRINK_RATIO = 0.75;
export type { FrameBudgetOutcome } from "./frameEncoder/frameBudgetOutcome.ts";
export type { FrameEncodeOutcome } from "./frameEncoder/frameEncodeOutcome.ts";
export { MediaFrameBudget } from "./frameEncoder/mediaFrameBudget.ts";

/**
 * 帧编码器：把一帧 RGBA 像素变成「在字节预算内的 PNG」。
 *
 * ## 预算为什么是硬约束
 *
 * 每交付一帧，它都会以 base64 形式进入模型上下文——**大小即成本，超限即报错**。
 * 故本类按「先按长边上限缩放 → 编码 → 仍超单帧上限则继续缩小 → 仍超则丢弃并说明」
 * 四步走完，任何一步都不静默：缩小了记 `shrunk`，丢弃了给出 `reason`，
 * 由调用方把这些事实逐条回灌给模型（模型据此知道"这帧是缩过的"）。
 *
 * ## 为什么用 PNG 而不是 JPEG（GIF 路径）
 *
 * GIF 是调色板 + 大面积纯色的图像，PNG 无损且**更小**；而 JPEG 会在色块边缘产生振铃，
 * 反而干扰「这个色块是什么颜色」这类判读。视频路径另用 JPEG（见 `FfmpegFrameExtractor`），
 * 因为那儿是连续色调画面，PNG 体积会大一个量级。
 */
export class FrameEncoder {
  /**
   * @param maxDimension 单帧长边上限（像素）。
   * @param maxFrameBytes 单帧字节上限。
   */
  public constructor(
    private readonly maxDimension: number,
    private readonly maxFrameBytes: number,
  ) {}

  /**
   * 编码一帧（必要时缩小）。
   *
   * @param raster 已合成的整图帧（RGBA）。
   * @returns 编码结果；超出预算且缩无可缩时 `ok:false` 并给出原因。
   */
  public encode(raster: RasterImage): FrameEncodeOutcome {
    let current = RasterScaler.fit(raster, this.maxDimension);
    let shrunk = current !== raster;
    let lastBytes = 0;
    for (let attempt = 0; attempt <= MAX_SHRINK_ATTEMPTS; attempt += 1) {
      const bytes = PngEncoder.encode(current);
      lastBytes = bytes.byteLength;
      if (bytes.byteLength <= this.maxFrameBytes) {
        return {
          ok: true,
          bytes,
          width: current.width,
          height: current.height,
          shrunk,
          reason: undefined,
        };
      }
      const longest = Math.max(current.width, current.height);
      if (attempt === MAX_SHRINK_ATTEMPTS || longest <= MIN_DIMENSION) {
        break;
      }
      current = RasterScaler.resize(
        current,
        Math.max(MIN_DIMENSION, Math.round(current.width * SHRINK_RATIO)),
        Math.max(MIN_DIMENSION, Math.round(current.height * SHRINK_RATIO)),
      );
      shrunk = true;
    }
    return {
      ok: false,
      bytes: undefined,
      width: current.width,
      height: current.height,
      shrunk,
      reason:
        `单帧编码后 ${String(lastBytes)} 字节，超过单帧上限 ` +
        `${String(this.maxFrameBytes)} 字节，且已缩到 ${String(current.width)}×` +
        `${String(current.height)} 仍不达标`,
    };
  }
}
