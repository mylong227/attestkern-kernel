import type { GifDecodedFrame } from "../../../contracts/ports/media/gifDecodedFrame.ts";

/** 解码选项。 */
export interface GifDecodeOptions {
  /**
   * 只保留这些源帧序号（`undefined`＝全保留）。
   *
   * 注意：**画布状态依赖全部前序帧**（处置方式会累积），故前序帧仍会被逐帧解码与合成，
   * 只是不做像素快照，省下的是内存与编码成本，而不是 CPU。
   */
  readonly wantedIndices?: ReadonlySet<number> | undefined;
  /**
   * 每解出一帧即回调（流式模式）。
   *
   * 与 `wantedIndices` 可同时使用：回调拿到的是**每一帧**，保留的只是被选中的那些。
   * 场景采样靠它把选择逻辑放在解码过程中（内存上界由回调方自己控制），
   * 从而避免「先全解出来再挑」的内存炸弹。
   */
  readonly onFrame?: ((frame: GifDecodedFrame) => void) | undefined;
  /** 解到该源帧序号（含）即停止——用于「只要前 N 帧」时避免把整部长动画解完。 */
  readonly stopAfterIndex?: number | undefined;
  /** 只扫结构与时长，不解码 LZW、不合成像素（探测快路径）。 */
  readonly skipPixels?: boolean | undefined;
  /** 结构扫描的帧数硬上限（防止病态/恶意文件把内存吃满）；超限即 `truncated`。 */
  readonly maxFrames?: number | undefined;
}
