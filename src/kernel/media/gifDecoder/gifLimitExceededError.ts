import { MediaFormatError } from "../../../contracts/errors/mediaFormatError.ts";

/**
 * 超出 GIF 解码硬上限（尺寸类）。
 *
 * 为什么单独一个类：`scanBlocks` 把**中段损坏**的 `MediaFormatError` 当作"截断"容错，
 * 但超大尺寸不是损坏，而是必须整份拒绝的输入（否则分配即可 OOM）。本类让它穿透容错层。
 */
export class GifLimitExceededError extends MediaFormatError {}
