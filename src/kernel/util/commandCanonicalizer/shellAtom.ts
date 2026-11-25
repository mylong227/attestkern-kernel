import type { ShellAtomMode } from "./shellAtomMode.ts";

/** 无损词法原子：同一引用模式下的一段原文。 */
export interface ShellAtom {
  /** 该段原文的来源（未引用 / 单引号内 / 双引号内 / 反斜杠转义 / 元字符操作符）。 */
  readonly mode: ShellAtomMode;
  /** 原文片段（转义原子只含被转义的那个字符；操作符原子含 `&&`/`||` 等原样符号）。 */
  readonly text: string;
}
