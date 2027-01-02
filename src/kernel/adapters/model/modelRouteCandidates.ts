import type { ModelCapabilityAxis } from '../../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelRequest } from '../../../contracts/ports/model/modelRequest.ts';
import type { RouterEntry } from '../../../contracts/ports/model/routerEntry.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { BudgetedModel } from './budgetedModel.ts';
import { ModelCapabilityExplainer } from './capability/modelCapabilityExplainer.ts';
import { ModelRequirementAxes } from './capability/modelRequirementAxes.ts';

/** 单次路由的可用候选，保留原始下标以便统计和角色绑定。 */
export class ModelRouteCandidates {
  public readonly indices: readonly number[];
  public readonly skipped: readonly string[];
  public readonly requiredTokens: number;
  /** 与 `skipped` 同下标：该候选被跳过时涉及的能力轴（流式 / 上下文上限也映射到轴）。 */
  private readonly skippedAxes: readonly (ModelCapabilityAxis | undefined)[];

  public constructor(entries: readonly RouterEntry[], request: ModelRequest,
    input: { readonly tokens: number; readonly streaming: boolean }) {
    const required = ModelRequirementAxes.routeOf(request);
    const indices: number[] = [];
    const skipped: string[] = [];
    const axes: (ModelCapabilityAxis | undefined)[] = [];
    this.requiredTokens = input.tokens + (request.maxOutputTokens ?? 0);
    for (const [index, entry] of entries.entries()) {
      const metered = entry.adapter instanceof BudgetedModel ? entry.adapter : undefined;
      const needed = request.maxOutputTokens === undefined && metered
        ? input.tokens + metered.defaultOutputTokens : this.requiredTokens;
      const missing = required.find(capability => !entry.capabilities?.includes(capability));
      if (input.streaming && !(metered ? metered.supportsStreaming : entry.adapter.stream)) {
        skipped.push(`${index}:不支持 stream`);
        axes.push('streaming');
      } else if (missing) {
        skipped.push(`${index}:${entry.capabilities ? 'unsupported' : 'unknown'}-${missing}`);
        axes.push(ModelRequirementAxes.axisOfRoute(missing));
      } else if (entry.maxContextTokens !== undefined && entry.maxContextTokens < needed) {
        skipped.push(`${index}:context`);
        axes.push('maxContext');
      } else {
        indices.push(index);
      }
    }
    this.indices = indices;
    this.skipped = skipped;
    this.skippedAxes = axes;
  }

  /**
   * 被跳过候选的可读说明（EX-01）：点名模型、缺哪项、可选修复方式。
   * @param entries 路由条目（与构造时同一份，下标对应）。
   * @returns 逐候选的说明；没有被跳过的候选时为空串。
   */
  public describe(entries: readonly RouterEntry[]): string {
    return this.skipped.map((reason, position) => {
      const entry = entries[Number.parseInt(reason, 10)];
      const axis = this.skippedAxes[position];
      const fix = axis === undefined ? '' : ` → ${ModelCapabilityExplainer.fix(axis)}`;
      return `${reason}（模型 "${entry?.model ?? '?'}"）${fix}`;
    }).join('；');
  }

  /** 明确指定的角色不能静默切换到另一角色的模型。 */
  public require(index: number): number {
    if (this.indices.includes(index)) return index;
    throw new AttestError(ErrorCode.NOT_SUPPORTED, `路由目标不满足请求要求：${this.skipped.join(',')}`);
  }
}
