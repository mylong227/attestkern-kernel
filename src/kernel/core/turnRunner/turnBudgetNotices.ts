import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';

/**
 * TurnRunner 预算提醒的文案落账协作者（R1 上帝类收口）：软预算提醒 / 硬预算熔断 /
 * 成本信封超限三段「log.warn + recorder.system(HarnessTexts…)」的固定组合收进静态类，
 * 判定留在 TurnRunner（它持有 stepRunner 与预算数值），本类只做「告知模型」这一件事。
 */
export class TurnBudgetNotices {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 软预算提醒（每回合至多一次）：注入「开始收尾」提示并让 StepRunner 进入收尾模式。
   * @param recorder 会话记录器（system 事件落账）。
   * @param wrapUp StepRunner 的收尾模式开关（可选；缺省跳过）。
   * @param usageTokens 本回合累计 token。
   * @param softBudget 软预算上限。
   */
  public static softNudge(
    recorder: { readonly diagnostics?: Pick<HostLogger, 'warn'>; system(text: string): unknown },
    wrapUp: (() => void) | undefined,
    usageTokens: number,
    softBudget: number,
  ): void {
    recorder.diagnostics?.warn('turn.soft_token_budget_nudge', {
      usageTokens,
      softBudget,
    });
    recorder.system(
      HarnessTexts.runtime('softBudgetNotice', {
        usage: String(usageTokens),
        budget: String(softBudget),
      }),
    );
    wrapUp?.();
  }

  /**
   * 硬预算熔断：注入「已到预算上限」提示（调用方据此返回 stop=true）。
   * @param recorder 会话记录器。
   * @param usageTokens 本回合累计 token。
   * @param budget 硬预算上限。
   */
  public static hardStop(
    recorder: { readonly diagnostics?: Pick<HostLogger, 'warn'>; system(text: string): unknown },
    usageTokens: number,
    budget: number,
  ): void {
    recorder.diagnostics?.warn('turn.token_budget_reached', { usageTokens, budget });
    recorder.system(
      HarnessTexts.runtime('hardBudgetNotice', {
        usage: String(usageTokens),
        budget: String(budget),
      }),
    );
  }
}
