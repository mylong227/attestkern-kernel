
import { KernelTexts } from './kernelTexts.ts';/**
 * 正则「灾难性回溯」预筛（2026-11-07 审计 P1-30）。
 *
 * ## 为什么需要
 *
 * `grep` 的正则来自模型，直接在整仓文件上 `exec`：`(a+)+$` 一类模式遇到一条长
 * 不匹配行即可把事件循环挂死数分钟（ReDoS）——整条 agent 循环随之停摆，且没有超时
 * 可以打断同步正则执行。JS 没有正则超时 API，故在**编译期**拒掉已知的高危形态：
 *
 * 1. 量词套量词（`(a+)+`、`(?:a*)*`、`(a{2,}){3,}`）：指数回溯的头号形态；
 * 2. 量词化分组内出现「或」分支（`(a|aa)+`）：同长度多路径 ⇒ 指数爆炸；
 * 3. 量词化反向引用（`(\w+)\1*`）：回溯路径不可预测。
 *
 * 这是**启发式**而非完备判定：它只拒最经典的爆炸形态，不承诺「放行的模式一定线性」。
 * 放行后的残余风险由 grep 的 `max_results` 上限与逐文件扫描（不跨文件拼接）限制。
 */
export class ReDoSScreen {
  /** 模式长度上限（超长模式人工审查成本高于收益）。 */
  private static readonly MAX_PATTERN_LENGTH = 500;

  private constructor() {}

  /**
   * 判定模式是否可安全下放给 `RegExp`。
   *
   * @param source 正则源文本（已去掉内联修饰符）。
   * @returns 安全时为 `{safe:true}`；否则给出可行动原因。
   */
  public static inspect(source: string): { readonly safe: true } | { readonly safe: false; readonly reason: string } {
    if (source.length > ReDoSScreen.MAX_PATTERN_LENGTH) {
      return {
        safe: false,
        reason: KernelTexts.get('reDoSScreen.inspect.reason.1', { arg0: String(source.length), arg1: String(ReDoSScreen.MAX_PATTERN_LENGTH) }),
      };
    }
    // 量词套量词：一个分组内含 `+ * {n,}`，分组本身又被 `+ * {n,}` 量词化。
    if (/\((?:\\.|[^()])*[+*{][^()]*\)[+*{]/u.test(source)) {
      return {
        safe: false,
        reason: KernelTexts.get('reDoSScreen.inspect.reason.2'),
      };
    }
    // 量词化的或分支：`(a|aa)+`。
    if (/\((?:\\.|[^()])*\|[^()]*\)[+*{]/u.test(source)) {
      return {
        safe: false,
        reason: KernelTexts.get('reDoSScreen.inspect.reason.3'),
      };
    }
    // 量词化反向引用：`(\w+)\1*`。
    if (/\\\d[+*{]/u.test(source)) {
      return {
        safe: false,
        reason: KernelTexts.get('reDoSScreen.inspect.reason.4'),
      };
    }
    return { safe: true };
  }
}
