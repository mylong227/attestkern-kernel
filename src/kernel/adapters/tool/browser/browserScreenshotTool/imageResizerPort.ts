
/** 截图缩放端口（内联最小定义：媒体栈删除后由嵌入方按需注入，缺省不缩放）。 */
export interface ImageResizerPort {
  resize(request: {
    readonly bytes: Uint8Array;
    readonly mediaType: string;
    readonly maxDimension: number;
    readonly maxBytes: number;
    readonly preferFormat: 'jpeg' | 'png';
  }): Promise<
    | {
        readonly resized: boolean;
        readonly mediaType: string;
        readonly bytes: Uint8Array;
        readonly width: number;
        readonly height: number;
      }
    | undefined
  >;
}
