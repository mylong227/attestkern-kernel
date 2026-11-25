
/**
 * 行尾风格（文件级，逐文件判定一次）。
 *
 * 为什么必须显式带着走（2026-11-11 审计 P2）：`split('\n')` 之后，CRLF 文件的行尾
 * 留着 `\r`，而补丁里的 `+` 行来自补丁自身的行尾——两者独立。旧实现把 `+` 行原样
 * 推入，于是「LF 补丁 + CRLF 文件」会写出混合行尾（新增行是 `\n`、其余是 `\r\n`），
 * 反之「CRLF 补丁 + LF 文件」会把 `\r` 带进 LF 文件。混合行尾让后续精确编辑退化到
 * 容错匹配、`git apply --check` 失败、编辑器整段重排。
 */
export interface ApplyContext {
  /** 当前文件行数组（原地拼接，含 CRLF 行尾的 `\r`）。 */
  readonly lines: string[];
  /** 文件的主流行尾：`'\r'` 表示 CRLF，`''` 表示 LF。 */
  readonly eol: string;
}
