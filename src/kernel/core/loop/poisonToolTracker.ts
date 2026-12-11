import { HarnessTexts } from '../../util/harnessTexts/harnessTexts.ts';

/**
 * 毒工具连败跟踪（M19-d）：同一工具连续失败达阈值后，下一步上下文动态尾段给出
 * 「换工具/改参数」的结构化提示，避免模型在坏工具上原样重试烧光步预算。
 *
 * 从 `StepToolExecutor` 抽出（2026-11-09 上帝类预算）：只持有计数表与渲染逻辑，
 * 不碰执行链路。
 */
export class PoisonToolTracker {
  private static readonly THRESHOLD = 3;
  private readonly streaks = new Map<string, { count: number; lastError: string }>();

  /**
   * 记一次工具结果：成功清零、失败累加并保留最近错误摘要。
   * @param toolName 工具名。
   * @param ok 是否成功。
   * @param errorText 失败原因（自由文本，取前 160 字符）。
   * @returns 无返回值。
   */
  public note(toolName: string, ok: boolean, errorText: string | undefined): void {
    if (ok) {
      this.streaks.delete(toolName);
      return;
    }
    const entry = this.streaks.get(toolName) ?? { count: 0, lastError: '' };
    entry.count += 1;
    entry.lastError = (errorText ?? HarnessTexts.runtime('unknownToolError')).slice(0, 160);
    this.streaks.set(toolName, entry);
  }

  /**
   * 达到连败阈值的工具提示。
   * @returns 提示文本（按工具名排序，输出确定）。
   */
  public notices(): string[] {
    const notices: string[] = [];
    for (const [tool, { count, lastError }] of this.streaks) {
      if (count >= PoisonToolTracker.THRESHOLD) {
        notices.push(
          HarnessTexts.runtime('poisonToolNotice', {
            tool,
            count: String(count),
            error: lastError,
          }),
        );
      }
    }
    return notices.sort();
  }
}
