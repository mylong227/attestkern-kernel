import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolIntent } from '../../contracts/ports/security/toolIntent/toolIntent.ts';
import type { ToolIntentMode } from '../../contracts/ports/security/toolIntent/toolIntentMode.ts';
import type { ToolIntentDecision } from '../../contracts/ports/security/toolIntent/toolIntentDecision.ts';
import type { ToolIntentPolicyPort } from '../../contracts/ports/security/toolIntent/toolIntentPolicyPort.ts';
import { ToolIntentClassifier } from './toolIntentClassifier.ts';
import { log } from './logger.ts';

/**
 * 每动作意图授权（2026-10-24；阶段4-d-7 归 util，ADR-007）。
 *
 * 与审批/沙箱/RBAC 正交：本类回答「这个动作是什么意图、在当前策略下是否允许」。
 * 默认 `shadow`：只记录高风险意图，不改变行为；`enforce` 才拒绝。
 *
 * 模式由组合根解析后注入构造（env 只在组合根读取）；本类零 env 依赖。
 */
export class ToolIntentPolicy implements ToolIntentPolicyPort {
  /**
   * 从原始 env 值解析模式（纯函数；env 读取由组合根负责）。
   * 未知值 fail-closed 到 shadow（不静默变 enforce）。
   */
  public static modeOf(raw: string | undefined): ToolIntentMode {
    return raw === 'off' || raw === 'shadow' || raw === 'enforce' ? raw : 'shadow';
  }

  /** 生效模式。 */
  private readonly mode: ToolIntentMode;

  /**
   * @param mode 策略模式（缺省 shadow；生产档由组合根按 env 解析后显式注入）。
   */
  public constructor(mode: ToolIntentMode = 'shadow') {
    this.mode = mode;
  }

  /**
   * 评估一次工具调用。
   * @param call 工具调用。
   * @returns 决策（含意图与理由）。
   */
  public evaluate(call: ToolCall): ToolIntentDecision {
    const intent = ToolIntentClassifier.classify(call);
    if (this.mode === 'off') {
      return { allow: true, requireApproval: false, reason: undefined, intent };
    }
    const high = intent.risk === 'high';
    if (this.mode === 'shadow') {
      if (high)
        log.warn('tool.intent.shadow_high_risk', { tool: call.name, reasons: intent.reasons });
      return { allow: true, requireApproval: high, reason: undefined, intent };
    }
    if (high) {
      const reason = `意图策略拒绝高风险动作（${String(intent.kind)}）：${String(intent.reasons.join(`；`))}`;
      log.warn('tool.intent.denied', { tool: call.name, reasons: intent.reasons });
      return { allow: false, requireApproval: false, reason, intent };
    }
    return { allow: true, requireApproval: false, reason: undefined, intent };
  }

  /**
   * 意图分类（薄委托）：真源在 {@link ToolIntentClassifier}。
   * @param call 工具调用。
   * @returns 意图。
   */
  public static classify(call: ToolCall): ToolIntent {
    return ToolIntentClassifier.classify(call);
  }
}
