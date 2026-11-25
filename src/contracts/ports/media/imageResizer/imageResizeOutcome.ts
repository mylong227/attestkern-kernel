
/** 缩放结果：编码产物 + 尺寸 + 是否真的缩小过。 */
export interface ImageResizeOutcome {
  /** 编码后的图片字节（可能是原图原样返回）。 */
  readonly bytes: Buffer;
  /** 编码后的 MIME 类型（格式转换时会与输入不同）。 */
  readonly mediaType: string;
  /** 编码后宽度（像素）。 */
  readonly width: number;
  /** 编码后高度（像素）。 */
  readonly height: number;
  /** 是否发生了缩小 / 转码（供调用方如实告知模型「看到的不是原图」）。 */
  readonly resized: boolean;
}
