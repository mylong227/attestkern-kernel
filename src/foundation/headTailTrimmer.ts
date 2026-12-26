
import type { HeadTailSplitOptions } from "./headTailTrimmer/headTailSplitOptions.ts";
export type { HeadTailSplitOptions } from "./headTailTrimmer/headTailSplitOptions.ts";

export class HeadTailTrimmer {
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 确定性头尾切分：不超上限原样返回 undefined（调用方零改动）；超上限返回
   * 头段、尾段与被移除字符数（调用方按文案模板自行拼接）。
   * @param content 原始内容。
   * @param options 上限与头/尾比例。
   * @returns 切分结果；未超上限为 undefined。
   */
  public static split(
    content: string,
    options: HeadTailSplitOptions,
  ): {
    readonly head: string;
    readonly tail: string;
    readonly removedChars: number;
  } | undefined {
    if (content.length <= options.maxChars) {
      return undefined;
    }
    const head = content.slice(0, Math.floor(options.maxChars * options.headRatio));
    const tail = content.slice(-Math.floor(options.maxChars * options.tailRatio));
    return {
      head,
      tail,
      removedChars: content.length - head.length - tail.length,
    };
  }
}
