import type { MediaFrame } from '../../../contracts/ports/media/mediaTypes/mediaFrame.ts';
import type { FrameBudgetOutcome } from "./frameBudgetOutcome.ts";

/**
 * 帧集合的**总字节**预算裁剪器。
 *
 * 单帧达标不等于整体达标：8 帧各 1.4 MB 合计 11 MB，base64 后近 15 MB，
 * 会把上下文与端点请求体一起撑爆。故在单帧上限之外还有一条**总额上限**。
 *
 * 裁剪方式同样是「均匀保留子集」：从「尽量多保留」开始逐档减少，直到总额达标——
 * 这与「丢掉最后几帧」有本质区别：后者会让模型完全看不到结尾部分
 * （而视频结尾往往是结论所在）。
 */
export class MediaFrameBudget {
  /**
   * 按总字节上限裁剪帧集合。
   *
   * @param frames 已完成单帧预算的帧（按时间升序）。
   * @param maxTotalBytes 总字节上限（≤0 表示不限制）。
   * @returns 保留的帧与被丢弃的帧数。
   */
  public static trim(frames: readonly MediaFrame[], maxTotalBytes: number): FrameBudgetOutcome {
    const total = frames.reduce((sum, frame) => sum + frame.bytes.byteLength, 0);
    if (maxTotalBytes <= 0 || total <= maxTotalBytes || frames.length <= 1) {
      return { frames, dropped: 0 };
    }
    for (let keep = frames.length - 1; keep >= 1; keep -= 1) {
      const subset = MediaFrameBudget.evenlySpaced(frames, keep);
      const bytes = subset.reduce((sum, frame) => sum + frame.bytes.byteLength, 0);
      if (bytes <= maxTotalBytes) {
        return {
          frames: MediaFrameBudget.renumber(subset),
          dropped: frames.length - subset.length,
        };
      }
    }
    return {
      frames: MediaFrameBudget.renumber(frames.slice(0, 1)),
      dropped: frames.length - 1,
    };
  }

  /**
   * 重编帧序号（裁剪后序号必须连续，否则模型会以为「中间少的那几帧被跳过了」）。
   *
   * @param frames 帧集合（升序）。
   * @returns 序号重编后的帧集合（`index` 从 0 连续递增）。
   */
  private static renumber(frames: readonly MediaFrame[]): readonly MediaFrame[] {
    return frames.map((frame, index) => ({ ...frame, index }));
  }

  /**
   * 从帧集合中等距取 `keep` 帧。
   *
   * @param frames 源帧（升序）。
   * @param keep 目标帧数（1 ≤ keep < frames.length）。
   * @returns 等距子集（保持升序）。
   */
  private static evenlySpaced(frames: readonly MediaFrame[], keep: number): readonly MediaFrame[] {
    const last = frames.length - 1;
    if (keep === 1) {
      return [frames[Math.floor(last / 2)] as MediaFrame];
    }
    const step = last / (keep - 1);
    const picked: MediaFrame[] = [];
    for (let index = 0; index < keep; index += 1) {
      // 下标上界：index ≤ keep - 1 ⇒ round(index × last / (keep - 1)) ≤ last。
      picked.push(frames[Math.round(index * step)] as MediaFrame);
    }
    return picked;
  }
}
