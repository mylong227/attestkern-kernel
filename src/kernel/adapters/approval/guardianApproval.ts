import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import { ReasoningBudget } from '../../core/api/tokens.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import type { GuardianApprovalOptions } from "./guardianApproval/guardianApprovalOptions.ts";
import type { GuardianPreAllowRule } from "./guardianApproval/guardianPreAllowRule.ts";
import { guardianPrompt } from './guardianPrompt.ts';
export type { GuardianApprovalOptions } from "./guardianApproval/guardianApprovalOptions.ts";
export type { GuardianPreAllowRule } from "./guardianApproval/guardianPreAllowRule.ts";

/** Guardian 审批适配器：预检命中直判，未命中送 LLM 审查。 */
export class GuardianApproval implements ApprovalPort {
  private readonly reasoningEffort = ReasoningBudget.auxiliary('guardian', undefined, adapterEnvironment.current());

  /**
   * 审批器标识：固定为 'guardian'，用于区分送 LLM 审查的 Guardian 实现。
   */
  public readonly name = 'guardian';

  /**
   * 行为自述（2026-12-12 CR R4/p01-1）：未命中预检 allow 的请求一律走 LLM 审查（异常即拒），
   * 从不无条件放行——组合守卫据此判定。
   */
  public readonly permitsEverything = false;

  /** 预检 deny 规则集（子串短语或正则，命中即拒，省一次 LLM 调用）。 */
  private readonly preDenyPatterns: readonly (string | RegExp)[];
  /**
   * 预检 allow 规则集（R5/p22-6：按工具绑定 + 显式锚定，构造期校验）。
   *
   * 裸 `RegExp` 曾允许 `/^ls\b/` 放行 `ls; curl … | sh`，也允许它命中**任何**工具的目标。
   * 现在每条规则必须声明 `toolName` 与匹配语义；未通过校验的配置在构造期抛错（fail-closed，
   * 而不是静默退化成「命中前缀就放行」）。
   */
  private readonly preAllowRules: readonly GuardianPreAllowRule[];

  /**
   * @param options Guardian 审批选项（模型端口与预检规则）。
   * @throws RangeError 预检放行规则未按工具绑定或未显式锚定时（配置错误当场暴露）。
   */
  public constructor(private readonly options: GuardianApprovalOptions) {
    this.preDenyPatterns = options.preDenyPatterns ?? [];
    const rules = options.preAllowRules ?? [];
    for (const rule of rules) {
      GuardianApproval.assertPreAllowRule(rule);
    }
    this.preAllowRules = rules;
  }

  /** 裁决请求。
   * @param request 审批请求（工具名与目标）。
   * @returns 预检命中时的直判结果；否则 LLM 审查裁决（异常即 deny）。
   */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    const pre = this.preCheck(request);
    if (pre !== undefined) {
      return pre;
    }
    return this.askGuardian(request);
  }

  /** 预检：明确危险即拒，明确安全即放。
   * @param request 审批请求（工具名决定哪些 allow 规则适用）。
   * @returns 命中预检规则时的直判；两者皆未命中为 undefined（转 LLM 审查）。
   */
  private preCheck(request: ApprovalRequest): ApprovalDecision | undefined {
    const target = request.target;
    // 子串短语按「规范化后子串包含」匹配；正则按原样匹配（与危险命令单一真源口径一致）。
    const normalized = target.toLowerCase().split(/\s+/).join(' ').replace(/ \| /g, '|');
    if (
      this.preDenyPatterns.some((pattern) =>
        typeof pattern === 'string' ? normalized.includes(pattern) : pattern.test(target),
      )
    ) {
      return 'deny';
    }
    // 放行只认**同一工具**的规则：不按工具收敛会把这层的「明确安全」扩成任意工具的通行证。
    for (const rule of this.preAllowRules) {
      if (rule.toolName !== request.toolName) continue;
      if (rule.pattern.test(target)) {
        return 'allow';
      }
    }
    return undefined;
  }

  /**
   * 校验一条预检放行规则（构造期 fail-closed）。
   * @param rule 预检放行规则。
   * @returns 无返回值。
   * @throws RangeError 工具名为空、正则带 `g`/`y` 标志、或锚点不符合声明语义。
   */
  private static assertPreAllowRule(rule: GuardianPreAllowRule): void {
    if (typeof rule.toolName !== 'string' || rule.toolName === '') {
      throw new RangeError(
        `Guardian preAllowRules 必须绑定工具名（toolName 非空）：收到 ${String(rule.toolName)}`,
      );
    }
    const source = rule.pattern.source;
    if (rule.pattern.global || rule.pattern.sticky) {
      throw new RangeError(
        `Guardian preAllowRules 禁止 g/y 标志（lastIndex 有状态会让同一规则时中时不中）：${rule.toolName} ${String(rule.pattern)}`,
      );
    }
    if (!source.startsWith('^')) {
      throw new RangeError(
        `Guardian preAllowRules 必须显式锚定（以 ^ 开头）：${rule.toolName} ${String(rule.pattern)}，` +
          `未锚定的规则会放行 \`ls; curl … | sh\` 这类前缀相同的另一条命令`,
      );
    }
    if ((rule.match ?? 'exact') === 'exact' && !source.endsWith('$')) {
      throw new RangeError(
        `Guardian preAllowRules 的 exact 语义要求以 $ 结尾（整串匹配）：${rule.toolName} ${String(rule.pattern)}；` +
          `只匹配前缀请显式声明 match: 'prefix'`,
      );
    }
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
        reasoningEffort: this.reasoningEffort,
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
