
/**
 * 文件行窗口（无第三方依赖，纯逻辑）：`read_file` 的取行内核。
 *
 * 为什么需要它：原 `read_file` **无 offset / limit、也不给行号**，于是形成本仓「读不给行号、
 * 改却要行号」的复合故障——模型只能整文件读回，再靠猜行号写 `apply_patch`，一猜偏就失败
 * （2026-09-19 能力盘点实测：6 类常见模型 diff 有 4 类直接失败，其中「行号写偏」居首）。
 *
 * 本类提供三个能力：
 * - **定点读取**（`offset` / `limit`），大文件不必整读，省上下文；
 * - **行号渲染**（默认开启），行号即真实行号，可直接用于 diff hunk 头；
 * - **确定性回报**（起止行 / 总行数 / 是否还有更多），让模型明确知道「读到哪了」，
 *   必须显式分页而不是以为文件就这么点内容。
 *
 * 与 `edit` 工具的配合：`edit` 的模糊匹配会剥掉行号前缀（见 `StringReplaceEditor`），
 * 所以这里带行号输出**不会**污染后续替换。
 */
/** 取行选项。 */
export interface LineWindowOptions {
  /** 起始行（1 起；默认 1）。 */
  readonly offset?: number;
  /** 最多返回多少行（默认 {@link FileLineWindow.DEFAULT_LINES}）。 */
  readonly limit?: number;
  /** 是否渲染行号前缀（默认 true）。 */
  readonly numbered?: boolean;
}
