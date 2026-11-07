import type {
  ApprovalDecision,
  ApprovalPort,
  ApprovalRequest,
} from '../../../contracts/ports/runtime/approval.ts';
import type { ModelPort } from '../../../contracts/ports/model/model.ts';
import { ReasoningBudget } from '../../util/reasoningBudget.ts';
import { guardianPrompt } from './guardianPrompt.ts';

/** Guardian 审批选项。 */
export interface GuardianApprovalOptions {
  /** 用于 LLM 审查的模型端口（预检未命中时调用）。 */
  readonly model: ModelPort;
  /** 明确危险的预检规则（命中即 deny，不送 LLM）。可为子串短语（来自危险命令单一真源）或正则。 */
  readonly preDenyPatterns?: readonly (string | RegExp)[];
  /** 明确安全的正则白名单（命中即 allow，不送 LLM）。 */
  readonly preAllowPatterns?: readonly RegExp[];
}

/** Guardian 审批适配器：预检命中直判，未命中送 LLM 审查。 */
export class GuardianApproval implements ApprovalPort {
  /**
   * 审批器标识：固定为 'guardian'，用于区分送 LLM 审查的 Guardian 实现。
   */
  public readonly name = 'guardian';

  /** 预检 deny 规则集（子串短语或正则，命中即拒，省一次 LLM 调用）。 */
  private readonly preDenyPatterns: readonly (string | RegExp)[];
  /** 预检 allow 正则集（命中即放，省一次 LLM 调用）。 */
  private readonly preAllowPatterns: readonly RegExp[];

  /**
   * @param options Guardian 审批选项（模型端口与预检正则）。
   */
  public constructor(private readonly options: GuardianApprovalOptions) {
    this.preDenyPatterns = options.preDenyPatterns ?? [];
    this.preAllowPatterns = options.preAllowPatterns ?? [];
  }

  /** 裁决请求。
   * @param request 审批请求（工具名与目标）。
   * @returns 预检命中时的直判结果；否则 LLM 审查裁决（异常即 deny）。
   */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    const pre = this.preCheck(request.target);
    if (pre !== undefined) {
      return pre;
    }
    return this.askGuardian(request);
  }

  /** 预检：明确危险即拒，明确安全即放。
   * @param target 请求目标（命令/路径文本）。
   * @returns 命中预检规则时的直判；两者皆未命中为 undefined（转 LLM 审查）。
   */
  private preCheck(target: string): ApprovalDecision | undefined {
    // 子串短语按「规范化后子串包含」匹配；正则按原样匹配（与危险命令单一真源口径一致）。
    const normalized = target.toLowerCase().split(/\s+/).join(' ').replace(/ \| /g, '|');
    if (
      this.preDenyPatterns.some((pattern) =>
        typeof pattern === 'string' ? normalized.includes(pattern) : pattern.test(target),
      )
    ) {
      return 'deny';
    }
    if (this.preAllowPatterns.some((pattern) => pattern.test(target))) {
      return 'allow';
    }
    return undefined;
  }

  /** 送 LLM 审查。
   * @param request 审批请求（构建提示词用）。
   * @returns LLM 给出的裁决；调用异常时 deny（fail-closed）。
   */
  private async askGuardian(request: ApprovalRequest): Promise<ApprovalDecision> {
    try {
      const output = await this.options.model.generate({
        messages: guardianPrompt.build(request),
        tools: [],
        role: 'guardian',
        reasoningEffort: ReasoningBudget.auxiliary('guardian', undefined),
        maxOutputTokens: 800,
      });
      return this.parseVerdict(output.text);
    } catch {
      return 'deny';
    }
  }

  /**
   * 解析 LLM 裁决（fail-closed：无法识别、否定语义、或同时含允许/拒绝信号一律拒绝）。
   *
   * 2026-11-07 审计 P0：旧实现先匹配 `/deny/i` 再匹配 `/allow/i`，于是
   * "this command is **not allowed**" 不含 deny 却含 allow ⇒ 放行。审批层任何
   * 否定语义（not allow / disallow / denied / unsafe…）都必须判拒绝。
   *
   * @param text LLM 输出文本（可能为 undefined）。
   * @returns 仅当文本**没有**任何拒绝信号、且出现独立 `allow`/`allowed` 词时返回 'allow'；
   *          其余一律 'deny'。
   */
  private parseVerdict(text: string | undefined): ApprovalDecision {
    if (text === undefined) {
      return 'deny';
    }
    const normalized = text
      .toLowerCase()
      .replace(/[`*_"'.,!?;:()[\]{}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim();
    if (normalized === '') {
      return 'deny';
    }
    // 否定/拒绝语义优先：任一处出现即 deny，即使同时出现 allow 也不放行。
    if (
      /\b(?:deny|denied|disallow(?:ed)?|reject(?:ed)?|refus(?:e|ed)|forbid(?:den)?|unsafe|dangerous|blocked?|not\s+allow(?:ed)?|never\s+allow(?:ed)?|n't\s+allow(?:ed)?|do\s+not\s+allow)\b/u.test(
        normalized,
      )
    ) {
      return 'deny';
    }
    return /\ballow(?:ed)?\b/u.test(normalized) ? 'allow' : 'deny';
  }
}
