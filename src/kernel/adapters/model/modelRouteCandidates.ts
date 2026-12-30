import type { ModelRequest } from '../../../contracts/ports/model/modelRequest.ts';
import type { RouterEntry } from '../../../contracts/ports/model/routerEntry.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { BudgetedModel } from './budgetedModel.ts';

/** 单次路由的可用候选，保留原始下标以便统计和角色绑定。 */
export class ModelRouteCandidates {
  public readonly indices: readonly number[];
  public readonly skipped: readonly string[];
  public readonly requiredTokens: number;

  public constructor(entries: readonly RouterEntry[], request: ModelRequest,
    input: { readonly tokens: number; readonly streaming: boolean }) {
    const required: NonNullable<RouterEntry['capabilities']>[number][] = [];
    if (request.tools.length || request.messages.some(m => m.role === 'tool' || m.toolCalls?.length)) required.push('tools');
    if (request.responseFormat && request.responseFormat.kind !== 'text') required.push(request.responseFormat.kind);
    if (request.messages.some(m => m.images?.length)) required.push('images');
    if (request.messages.some(m => m.files?.length)) required.push('files');
    const indices: number[] = [];
    const skipped: string[] = [];
    this.requiredTokens = input.tokens + (request.maxOutputTokens ?? 0);
    for (const [index, entry] of entries.entries()) {
      const metered = entry.adapter instanceof BudgetedModel ? entry.adapter : undefined;
      const needed = request.maxOutputTokens === undefined && metered
        ? input.tokens + metered.defaultOutputTokens : this.requiredTokens;
      const missing = required.find(capability => !entry.capabilities?.includes(capability));
      if (input.streaming && !(metered ? metered.supportsStreaming : entry.adapter.stream)) {
        skipped.push(`${index}:不支持 stream`);
      } else if (missing) {
        skipped.push(`${index}:${entry.capabilities ? 'unsupported' : 'unknown'}-${missing}`);
      } else if (entry.maxContextTokens !== undefined && entry.maxContextTokens < needed) {
        skipped.push(`${index}:context`);
      } else {
        indices.push(index);
      }
    }
    this.indices = indices;
    this.skipped = skipped;
  }

  /** 明确指定的角色不能静默切换到另一角色的模型。 */
  public require(index: number): number {
    if (this.indices.includes(index)) return index;
    throw new AttestError(ErrorCode.NOT_SUPPORTED, `路由目标不满足请求要求：${this.skipped.join(',')}`);
  }
}
