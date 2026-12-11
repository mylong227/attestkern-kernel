/**
 * 指令信道完整性检测（M103，Multi-CaMeL `instruction-channel integrity` 的 verbatim
 * 可判子集）：子代理调用的 `task`（指令信道）里出现了**本回合工具输出的原文片段**——
 * 即父代理把不可信数据当指令转发给子代理（boundary laundering 的 verbatim 形态）。
 *
 * 判定算法（确定性、零模型调用）：task 侧以 16 字符窗口逐位滑动，任一窗口被某条
 * 规范化输出包含即命中（review-r15：输出侧定步长会与实际片段错位漏检）。16 字符是误报/漏报的
 * 折中锚点——短片段（路径、单词）会大量误报，长片段漏检碎化注入。
 *
 * 诚实边界：**verbatim 子集**——paraphrase 洗白（改写复述）、非连续拼接漏检；完整
 * 消除需解释器级 provenance 追踪（本仓无 PLLM/QLLM 双解释器，R15+ 评估）。
 */
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

export class ToolOutputLeak {
  /** verbatim 窗口长度（字符）。 */
  public static readonly MIN_FRAGMENT_CHARS = 16;

  /** 纯静态类：禁止实例化。 */
  // 纯静态类：全部入口均为 static，任何路径都不会实例化，构造器体运行期不可达。
  /* v8 ignore next 1 */
  private constructor() {}

  /**
   * 规范化文本：压缩全部空白为单空格并去首尾（CJK/ASCII 通用——注入载荷的排版
   * 抖动不应躲过检测，也不应制造误报）。
   * @param text 原文。
   * @returns 规范化文本。
   */
  public static normalize(text: string): string {
    return text.replace(/\s+/gu, ' ').trim();
  }

  /**
   * 检测 task 是否包含任一工具输出的 verbatim 片段。
   * @param task 子代理调用的 task 参数（指令信道）。
   * @param outputs 本回合工具输出原文列表（调用方截取最近 N 条；空 = 无从泄漏）。
   * @param minFragmentChars 窗口长度（缺省 {@link MIN_FRAGMENT_CHARS}）。
   * @returns 命中的片段（task 与输出共享的 16+ 字符原文）；无命中为 undefined。
   */
  public static leakOf(
    task: string,
    outputs: readonly string[],
    minFragmentChars: number = ToolOutputLeak.MIN_FRAGMENT_CHARS,
  ): string | undefined {
    const normalizedTask = ToolOutputLeak.normalize(task);
    if (normalizedTask.length < minFragmentChars) {
      return undefined;
    }
    const normalizedOutputs = outputs
      .map((raw) => ToolOutputLeak.normalize(raw))
      .filter((output) => output.length >= minFragmentChars);
    if (normalizedOutputs.length === 0) {
      return undefined;
    }
    // 在 task 侧逐位滑窗（review-r15：输出侧定步长与实际泄漏片段不对齐会漏检）。
    for (let start = 0; start + minFragmentChars <= normalizedTask.length; start += 1) {
      const window = normalizedTask.slice(start, start + minFragmentChars);
      for (const output of normalizedOutputs) {
        if (output.includes(window)) {
          return window;
        }
      }
    }
    return undefined;
  }

  /**
   * 从会话事件流取最近的工具结果原文（调用方喂给 {@link leakOf}）。
   *
   * 口径：只取 `tool_result` 且 payload.ok === true 的 output（失败结果的错误文案不是
   * 攻击者可控数据信道）；取最近 10 条、每条截断到 2 KiB（匹配成本有界）。
   * **M120 有界化**：事件流逆序扫、收满 10 条即停（此前正序全史扫 + `slice(-10)`——
   * 该函数在 capflow 闭包里**每次工具调用**读时求值，8k 事件实测 ≈0.4ms/次）；
   * 输出序不变（unshift 保事件序）。
   * @param events 会话事件流。
   * @returns 工具输出原文列表（按事件序）。
   */
  public static recentOutputsOf(events: readonly SessionEvent[]): readonly string[] {
    const outputs: string[] = [];
    for (let i = events.length - 1; i >= 0 && outputs.length < 10; i -= 1) {
      const event = events[i];
      if (event === undefined || event.type !== 'tool_result') continue;
      const payload = event.payload as { ok?: unknown; output?: unknown } | undefined;
      if (payload === undefined || payload.ok !== true) continue;
      if (typeof payload.output !== 'string' || payload.output === '') continue;
      outputs.unshift(payload.output.slice(0, 2_048));
    }
    return outputs;
  }
}
