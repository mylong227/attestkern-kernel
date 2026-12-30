import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { CostBudgetPort } from '../../../../contracts/ports/model/costBudgetPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * 成本预算状态工具（#S29 / P5）：让模型随时自查当前花费 / 剩余 / token 累计 / 缓存折抵 /
 * 是否已熔断 / 是否已触及软阈值（建议降级），便于在临近硬预算时主动收敛（少调用、精简输出），
 * 而不是被 `BudgetExceededError` 硬断。仅当配置了 `costBudgetUsd` 时注册。
 */
export class BudgetStatusTool {
  /**
   * 工具定义：budget_status 工具的名称、描述与参数 schema。
   * 让模型自查当前成本预算（上限/已花费/剩余/token/缓存折抵/软硬阈值），临近上限时主动收敛用量。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.budgetStatus,
    description: ToolTexts.description(TOOL_NAMES.budgetStatus),
    parameters: {
      type: 'object',
      properties: {},
    },
  };

  /**
   * @param budget 成本预算端口（快照只读，不产生调用花费）。
   */
  public constructor(private readonly budget: Pick<CostBudgetPort, 'snapshot'>) {}

  /** 返回当前预算快照。
   * @param call 工具调用（本工具无参数）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：JSON 文本含上限/已花费/剩余/token 累计/缓存折抵/软硬阈值。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const snap = this.budget.snapshot();
    const unmeasuredModels = snap.unmeasuredModels ?? [];
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify(
        {
          limitUsd: snap.limitUsd,
          spentUsd: Number(snap.spentUsd.toFixed(6)),
          remainingUsd: Number(snap.remainingUsd.toFixed(6)),
          totalPromptTokens: snap.totalPromptTokens,
          totalCompletionTokens: snap.totalCompletionTokens,
          cachedPromptTokens: snap.cachedPromptTokens,
          savedUsd: Number(snap.savedUsd.toFixed(6)),
          softLimitUsd: Number(snap.softLimitUsd.toFixed(6)),
          softExceeded: snap.softExceeded,
          degradeSuggested: snap.degradeSuggested,
          exceeded: snap.exceeded,
          unpricedModels: snap.unpricedModels,
          unmeasuredModels,
          pendingUsageCount: snap.pendingUsage?.length ?? 0,
          pricingNote:
            snap.unpricedModels.length === 0
              ? `全部调用命中价目表，花费按已知单价累计。`
              : `这些模型没有价目，未核对的花费采用兜底价估算，可能与真实账单不同：${String(snap.unpricedModels.join(', '))}`,
          usageNote:
            unmeasuredModels.length === 0
              ? `全部调用的 token 用量均来自端点回传。`
              : `以下模型的用量曾需估算或有缺失字段按 0 记账，花费可能被低估。硬预算余额已扣除在途和未决保留额：${String(unmeasuredModels.join(', '))}`,
        },
        null,
        2,
      ),
    };
  }
}
