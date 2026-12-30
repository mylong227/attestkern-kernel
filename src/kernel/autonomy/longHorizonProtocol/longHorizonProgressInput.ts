
/** `appendProgress()` 的结构化输入（字符串输入按「备注」处理）。 */
export interface LongHorizonProgressInput {
  /** 本轮用户提示（会压成一行并截断，避免 progress 被长 prompt 撑爆）。 */
  readonly userPrompt?: string | undefined;
  /** 本轮工具失败次数。 */
  readonly toolFailures?: number | undefined;
  /** 失败的工具名（可重复；最多记录 8 个）。 */
  readonly failedTools?: readonly string[] | undefined;
  /** 验证结论。 */
  readonly verify?: 'passed' | 'failed' | 'skipped' | 'not-run' | 'inconclusive' | 'stale' | 'cancelled' | undefined;
  /** 验证细节（退出码/摘要）。 */
  readonly verifyDetail?: string | undefined;
  /** 追加备注（自由文本）。 */
  readonly note?: string | undefined;
  /** 记录时间（缺省当前时刻；测试可注入）。 */
  readonly at?: Date | undefined;
}
