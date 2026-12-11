import type { EscalationDecision } from '../../../contracts/ports/runtime/escalation/escalationDecision.ts';
import type { EscalationPort } from '../../../contracts/ports/runtime/escalation/escalationPort.ts';
import type { EscalationRequest } from '../../../contracts/ports/runtime/escalation/escalationRequest.ts';
import type { AskEscalationOptions } from "./askEscalation/askEscalationOptions.ts";
export type { AskEscalationOptions } from "./askEscalation/askEscalationOptions.ts";

/** 询问式升级审批适配器：提权与否完全由 askHandler 决定（不预设策略）。 */
export class AskEscalation implements EscalationPort {
  /**
   * 升级器标识：固定为 'ask'，用于在多升级后端中区分交互式提权实现。
   */
  public readonly name = 'ask';

  /** 交互裁决器（构造时从 options 固定，运行期不可替换）。 */
  private readonly askHandler: (request: EscalationRequest) => Promise<EscalationDecision>;

  public constructor(
    /** 升级选项：唯一必填项为 askHandler 交互裁决器。 */
    options: AskEscalationOptions,
  ) {
    this.askHandler = options.askHandler;
  }

  /** 委派给 askHandler 裁决。
   * @param request 升级请求（含目标动作与上下文）。
   * @returns 交互裁决器的结论（escalate 或 abort）。
   */
  public async decide(request: EscalationRequest): Promise<EscalationDecision> {
    return this.askHandler(request);
  }
}
