
/**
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

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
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
        reason: `正则过长（${String(source.length)} > ${String(ReDoSScreen.MAX_PATTERN_LENGTH)} 字符）：请缩小匹配范围`,
      };
    }
    const nested = ReDoSScreen.nestedQuantifierProblem(source);
    if (nested === 'quantifier') {
      return {
        safe: false,
        reason: `检测到「量词套量词」（如 (a+)+ / (?:(a+))+）：可能触发灾难性回溯，请改写为不含嵌套量词的模式`,
      };
    }
    if (nested === 'alternation') {
      return {
        safe: false,
        reason: `检测到「量词化的或分支」（如 (a|aa)+）：可能触发指数回溯，请改写模式`,
      };
    }
    // 量词化反向引用：`(\w+)\1*`。
    if (/\\\d[+*{]/u.test(source)) {
      return {
        safe: false,
        reason: `检测到「量词化反向引用」（如 (\\w+)\\1+）：可能触发灾难性回溯，请改写模式`,
      };
    }
    return { safe: true };
  }

  /**
   * 结构扫描「量词套量词 / 量词化的或分支」（2026-12-12 CR5）。
   *
   * 为什么不再用单条启发式正则：旧实现要求「分组内不出现任何括号」，给内层分组套一层
   * `(?:…)` 即绕过（`(?:(a+))+` 实测放行后挂死事件循环）。这里按括号栈扫一遍：分组被
   * 量词化时看该分组内是否含量词/或分支，含量词的分组本身也向父层传播「已被量词化」。
   * @param source 正则源文本。
   * @returns 命中的形态；无命中为 undefined。
   */
  private static nestedQuantifierProblem(
    source: string,
  ): 'quantifier' | 'alternation' | undefined {
    const frames: { hasQuantifier: boolean; hasAlternation: boolean }[] = [];
    let index = 0;
    while (index < source.length) {
      const char = source[index]!;
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '[') {
        // 字符类：整体跳过（其中的 `[` `*` `(` 都是字面量）。
        index += 1;
        while (index < source.length && source[index] !== ']') {
          if (source[index] === '\\') index += 1;
          index += 1;
        }
        index += 1;
        continue;
      }
      if (char === '(') {
        frames.push({ hasQuantifier: false, hasAlternation: false });
        index = ReDoSScreen.groupPrefixEnd(source, index + 1);
        continue;
      }
      if (char === ')') {
        const frame = frames.pop();
        index += 1;
        const quantified = ReDoSScreen.quantifierLengthAt(source, index) > 0;
        if (quantified) {
          index += ReDoSScreen.quantifierLengthAt(source, index);
          if (frame?.hasQuantifier === true) return 'quantifier';
          if (frame?.hasAlternation === true) return 'alternation';
        }
        const parent = frames[frames.length - 1];
        if (parent !== undefined) {
          if (frame?.hasQuantifier === true || quantified) parent.hasQuantifier = true;
          if (frame?.hasAlternation === true) parent.hasAlternation = true;
        }
        continue;
      }
      if (char === '|') {
        const frame = frames[frames.length - 1];
        if (frame !== undefined) frame.hasAlternation = true;
        index += 1;
        continue;
      }
      const quantifierLength = ReDoSScreen.quantifierLengthAt(source, index);
      if (quantifierLength > 0) {
        const frame = frames[frames.length - 1];
        if (frame !== undefined) frame.hasQuantifier = true;
        index += quantifierLength;
        continue;
      }
      index += 1;
    }
    return undefined;
  }

  /**
   * 跳过分组起始处的 `(?…)` 前缀（`: / = / ! / <= / <! / <name>`）。
   * @param source 正则源文本。
   * @param start `(` 之后的下标。
   * @returns 分组内容起始下标。
   */
  private static groupPrefixEnd(source: string, start: number): number {
    if (source[start] !== '?') return start;
    const marker = source[start + 1];
    if (marker === '<') {
      const after = source[start + 2];
      if (after === '=' || after === '!') return start + 3;
      const close = source.indexOf('>', start + 2);
      return close === -1 ? start + 2 : close + 1;
    }
    if (marker === ':' || marker === '=' || marker === '!') return start + 2;
    return start + 2;
  }

  /**
   * 下标处是否为量词，返回其字节长度（非量词为 0）。
   * @param source 正则源文本。
   * @param at 待判定下标。
   * @returns `*`/`+`/`{m,n}` 的长度；`?`（惰性/可选）不算回溯型量词。
   */
  private static quantifierLengthAt(source: string, at: number): number {
    const char = source[at];
    if (char === '*' || char === '+') return 1;
    if (char !== '{') return 0;
    const matched = /^\{\d+(?:,\d*)?\}/u.exec(source.slice(at));
    return matched === null ? 0 : matched[0].length;
  }
}
