
/**
 * 图片头解析（`view_image` 的元数据来源，无第三方依赖）。
 *
 * 为什么需要：把图片交给模型之前，先自己**确认它确实是图片**、并报出尺寸——
 * ① 防止把任意二进制当图片塞进模型（既浪费又可能触发接口错误）；
 * ② 尺寸是模型判断「这张图是不是我要的那张」的重要线索；
 * ③ 全部靠读文件头几个字节完成，不解码像素、不用任何图像库。
 */

/** 识别结果。 */
export interface ImageInfo {
  /** MIME 类型（如 `image/png`）。 */
  readonly mediaType: string;
  /** 宽度（像素）；无法解析时为 `undefined`。 */
  readonly width: number | undefined;
  /** 高度（像素）；无法解析时为 `undefined`。 */
  readonly height: number | undefined;
}
