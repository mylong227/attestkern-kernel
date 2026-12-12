import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ApprovalRule } from '../../../contracts/ports/approval/approvalRule.ts';
import type { ApprovalRuleDecision } from '../../../contracts/ports/approval/approvalRuleDecision.ts';
import { commandGlob, type CommandGlob } from './commandGlob.ts';
import type { RuleApprovalOptions } from "./ruleApproval/ruleApprovalOptions.ts";
export type { RuleApprovalOptions } from "./ruleApproval/ruleApprovalOptions.ts";

/** 规则审批适配器：deny 优先 → ask 次之 → allow → 默认决策（缺省 deny，fail-closed）。 */
export class RuleApproval implements ApprovalPort {
  /**
   * 审批器标识：固定为 'rules'，用于区分基于规则集的审批实现。
   */
  public readonly name = 'rules';

  /**
   * 行为自述（2026-12-12 CR）：`defaultDecision: 'allow'` 时，未命中任何规则的调用一律放行——
   * 行为等价 `AutoApproval`，组合守卫必须能看见这一点（按端口名 'rules' 判定会漏放）。
   * 规则表里存在 `deny` 项也不改变该自述：默认放行意味着**绝大多数**工具不经审批。
   * @returns 默认裁决为 allow 时为 true。
   */
  public get permitsEverything(): boolean {
    return this.defaultDecision === 'allow';
  }

  /** 规则未覆盖时的默认决策（构造时解析，缺省 deny）。 */
  private readonly defaultDecision: ApprovalRuleDecision;
  /** 'ask' 命中时的交互回调；未提供则 ask 一律拒绝。 */
  private readonly askHandler?:
    ((request: ApprovalRequest) => Promise<ApprovalDecision>) | undefined;
  /** 命令 glob 匹配器（用于 `commandGlob` 规则约束）。 */
  private readonly glob: CommandGlob;

  /**
   * @param options 规则审批选项（规则集、默认决策、ask 回调与 glob 匹配器）。
   */
  public constructor(private readonly options: RuleApprovalOptions) {
    // fail-closed：未显式配置 defaultDecision 时，规则未覆盖的请求一律拒绝，而非默认放行。
    this.defaultDecision = options.defaultDecision ?? 'deny';
    this.askHandler = options.askHandler;
    this.glob = options.glob ?? commandGlob;
  }

  /** 裁决请求。
   * @param request 审批请求（工具名、目标等）。
   * @returns 聚合裁决：deny 优先，其次 ask，再次 allow，否则默认决策。
   */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    const decisions = this.matchingDecisions(request);
    if (decisions.includes('deny')) {
      return 'deny';
    }
    if (decisions.includes('ask')) {
      return this.ask(request);
    }
    if (decisions.includes('allow')) {
      return 'allow';
    }
    return this.resolveDefault(request);
  }

  /** 默认决策解析（ask 需走回调）。
   * @param request 审批请求（ask 回调需要）。
   * @returns 默认决策；默认决策为 ask 时转交回调（无回调则 deny）。
   */
  private async resolveDefault(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.defaultDecision === 'ask') {
      return this.ask(request);
    }
    return this.defaultDecision;
  }

  /** 命中规则的决策集合。
   * @param request 审批请求。
   * @returns 全部命中规则的决策数组（保留规则顺序，供 deny/ask/allow 聚合）。
   */
  private matchingDecisions(request: ApprovalRequest): ApprovalRuleDecision[] {
    return this.options.rules
      .filter((rule) => this.matches(rule, request))
      .map((rule) => rule.decision);
  }

  /**
   * 规则是否匹配请求。
   *
   * 命令类约束（`commandPrefix` / `commandGlob`）按**规范化**后的命令比较：去首尾空白、
   * 折叠连续空白、统一小写；前缀还要求 token 边界（`rm` 不匹配 `rmdir`）。2026-12-11 CR
   * P1-5：此前裸 `startsWith` 让 `RM -rf /`、` rm -rf /`、`rm\t-rf /` 全部绕过内置 deny 规则。
   *
   * @param rule 待检验的审批规则。
   * @param request 审批请求。
   * @returns 工具名、命令前缀与命令 glob 条件均满足（未声明的条件跳过）为 true。
   */
  private matches(rule: ApprovalRule, request: ApprovalRequest): boolean {
    if (rule.toolName !== undefined && rule.toolName !== request.toolName) {
      return false;
    }
    const commandRule = rule.commandPrefix !== undefined || rule.commandGlob !== undefined;
    const target = commandRule ? RuleApproval.normalizeCommand(request.target) : request.target;
    if (rule.commandPrefix !== undefined) {
      const prefix = RuleApproval.normalizeCommand(rule.commandPrefix);
      if (target !== prefix && !target.startsWith(`${prefix} `)) {
        return false;
      }
    }
    if (rule.commandGlob !== undefined && !this.glob.matches(RuleApproval.normalizeCommand(rule.commandGlob), target)) {
      return false;
    }
    return true;
  }

  /**
   * 命令规范化（匹配专用，不改变执行文本）。
   *
   * @param value 原始命令或规则模式。
   * @returns 去首尾空白、空白折叠、小写化后的文本。
   */
  private static normalizeCommand(value: string): string {
    return value.trim().replace(/\s+/gu, ' ').toLowerCase();
  }

  /** ask 裁决：有回调走回调，无回调默认拒绝（安全）。
   * @param request 审批请求（透传给回调）。
   * @returns 回调给出的裁决；无回调时为 'deny'。
   */
  private async ask(request: ApprovalRequest): Promise<ApprovalDecision> {
    if (this.askHandler !== undefined) {
      return this.askHandler(request);
    }
    return 'deny';
  }
}
