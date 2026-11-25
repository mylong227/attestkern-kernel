import type { FindingSeverity } from "./findingSeverity.ts";
import type { PackCapability } from "./packCapability.ts";

/** 一条规则。 */
export interface ScanRule {
  /** 能力名。 */
  readonly capability: PackCapability;
  /** 严重级。 */
  readonly severity: FindingSeverity;
  /** 匹配模式（作用在**已去注释**的文本上）。 */
  readonly pattern: RegExp;
  /** 理由。 */
  readonly reason: string;
  /**
   * 是否允许命中**落在字符串字面量内**。
   *
   * 为什么需要这个开关：`require("child_process")` 的模块名本身就在字符串里——一律遮蔽字符串会让
   * **最该抓的证据**（导入危险模块）漏掉；而 `eval(` / `exec(` 这类**调用**只在代码里出现，
   * 字符串里出现属于"提及"（文档、错误消息），不该算证据。故按规则区分，而不是全局一刀切。
   */
  readonly stringOk: boolean;
}
