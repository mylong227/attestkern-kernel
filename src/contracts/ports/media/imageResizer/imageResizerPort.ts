import type { ImageResizeRequest } from './imageResizeRequest.ts';
import type { ImageResizeOutcome } from "./imageResizeOutcome.ts";

/**
 * 图片缩放端口。
 *
 * 实现按能力分流：有图像库（sharp）时做解码 → 缩放 → 重编码；
 * 无图像库时返回 `undefined`，调用方退化为历史行为。
 */
export interface ImageResizerPort {
  /** 实现名（用于诊断与错误文案）。 */
  readonly name: string;
  /**
   * 尝试把图片收敛到预算内。
   *
   * @param request 缩放请求（原始字节 + 预算）。
   * @returns 缩放结果；本实现无法处理该输入（解码失败 / 无缩放能力）时为 `undefined`。
   */
  resize(request: ImageResizeRequest): Promise<ImageResizeOutcome | undefined>;
}
