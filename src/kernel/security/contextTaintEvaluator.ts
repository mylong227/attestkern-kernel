import type { TaintAccumulatorPort } from '../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';
import type { TaintEvaluatorPort } from '../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';
import type { ToolEffectClass } from '../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import type { TaintLevel } from '../../contracts/ports/security/contextTaint/taintLevel.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { ContextTaint } from './contextTaint/contextTaint.ts';

/**
 * 污点评估端口实现（阶段4-d-6-b，ADR-007 第 3 类）：委托 `ContextTaint` 静态口径。
 *
 * 折叠器返回的 `ContextTaint` 实例结构满足 `TaintSnapshot`；效果类/step-up 判定与
 * 离线复核器同一口径（`ContextTaint.effectClassOf` / `needsStepUp`）。
 */
export class ContextTaintEvaluator implements TaintEvaluatorPort {
  /** {@inheritdoc TaintEvaluatorPort.accumulator} */
  public accumulator(): TaintAccumulatorPort {
    return ContextTaint.accumulator();
  }

  /** {@inheritdoc TaintEvaluatorPort.effectClassOf} */
  public effectClassOf(call: ToolCall): ToolEffectClass {
    return ContextTaint.effectClassOf(call);
  }

  /** {@inheritdoc TaintEvaluatorPort.needsStepUp} */
  public needsStepUp(effectClass: ToolEffectClass, level: TaintLevel): boolean {
    return ContextTaint.needsStepUp(effectClass, level);
  }
}
