
/**
 * shell 命令结构化解析（A3 工具层纵深第一环）。
 *
 * 设计口径（为什么不直接把命令降级为 argv 数组）：
 * `shell` 工具的**对外契约**明确包含管道与重定向（见 `tests/unit/shellTool.test.ts`
 * 「shell 语义是工具契约的一部分，不可退化为 argv 数组」），因此本解析器不改变执行形态，
 * 而是把命令**结构化**出来，供上层策略裁决：段、程序名、重定向、命令替换、串联。
 *
 * fail-closed：凡是**无法可靠判定**的命令（引号未闭合、空命令段、以分隔符结尾、含 NUL）
 * 一律返回 `ok:false`，由调用方决定拒绝还是仅记录——绝不「猜一个能跑的形态」。
 */

/** 命令结构化解析结果。 */
export interface ShellCommandPlan {
  /** 顶层命令段（按 `|` / `&&` / `||` / `;` / 换行 切分，均已去除首尾空白）。 */
  readonly segments: readonly string[];
  /** 各命令段的首个可执行程序名（已剥离前置 `NAME=VALUE` 环境变量赋值）。 */
  readonly programs: readonly string[];
  /** 是否含命令替换（`$(` 或反引号）——把数据变成命令的经典注入构造。 */
  readonly hasSubstitution: boolean;
  /** 是否含重定向（`>` / `>>` / `<` / `2>` / `&>` 等）。 */
  readonly hasRedirection: boolean;
  /** 是否含命令串联（`;` / `&&` / `||`）。 */
  readonly hasChaining: boolean;
}
