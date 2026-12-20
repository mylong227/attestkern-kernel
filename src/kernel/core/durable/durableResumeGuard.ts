import type { DurableResumeProblemCode } from '../../../contracts/ports/runtime/durable/durableResumeProblemCode.ts';
import type { DurableResumeReport } from '../../../contracts/ports/runtime/durable/durableResumeReport.ts';
import type { DurableResumeRequest } from '../../../contracts/ports/runtime/durable/durableResumeRequest.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * Durable 恢复守卫（B+ 方案 P2「durable 语义显式化」，不绑定 Temporal/DBOS）。
 *
 * 把 durable execution 的三件事写成机读语义：
 *  - **recovery unit**：以明确边界的工作单元为恢复粒度；
 *  - **effect ambiguity**：复用 EffectJournal 的对账状态，unknown 效果不可盲目重放；
 *  - **version contract**：代码变更期版本不一致且未声明兼容即拒绝恢复。
 *
 * fail-closed：任何守卫不通过 → `canResume=false`，并给出定向 problem code 与 effectId，
 * 让调用方走人工核对/补偿，而不是拿新代码重放旧现场造成二次副作用。
 */
export class DurableResumeGuard {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next */
  private constructor() {}

  /** 判定单个恢复单元能否安全 resume。 */
  public static evaluate(request: DurableResumeRequest): DurableResumeReport {
    const problems: DurableResumeProblemCode[] = [];
    const ambiguous: string[] = [];
    if (!request || typeof request !== 'object') {
      return { canResume: false, problems: ['INVALID_INPUT'], ambiguousEffects: [] };
    }
    const unit = request.unit;
    const version = request.version;
    const effects: readonly unknown[] = Array.isArray(request.effects) ? request.effects : [];
    if (!Array.isArray(request.effects)) problems.push('INVALID_INPUT');

    // 形状守卫：unit/version 必填字段与唯一 id；容忍 null/非对象脏输入，不抛裸异常。
    const unitObj = unit !== null && typeof unit === 'object' ? unit : undefined;
    const versionObj = version !== null && typeof version === 'object' ? version : undefined;
    if (unitObj === undefined || typeof unitObj.unitId !== 'string' || unitObj.unitId.trim() === '') {
      problems.push('INVALID_INPUT');
    }
    if (versionObj === undefined ||
        typeof versionObj.checkpointVersion !== 'string' || versionObj.checkpointVersion === '' ||
        typeof versionObj.currentVersion !== 'string' || versionObj.currentVersion === '') {
      problems.push('INVALID_INPUT');
    }
    const seen = new Set<string>();
    const validEffect = Shape.objectOf({
      effectId: Shape.matching(/\S/u), state: Shape.literal('none', 'completed', 'retry_safe', 'unknown'),
    });
    for (const e of effects) {
      if (!validEffect(e) || seen.has(e.effectId)) {
        problems.push('INVALID_INPUT');
        continue;
      }
      seen.add(e.effectId);
      if (e.state === 'unknown') {
        problems.push('EFFECT_AMBIGUOUS');
        ambiguous.push(e.effectId);
      }
    }
    const unitEffects = unitObj !== undefined && Array.isArray(unitObj.effectIds)
      ? unitObj.effectIds
      : undefined;
    const unitSet = new Set<string>();
    if (unitEffects === undefined || !unitEffects.every((id) => {
      if (typeof id !== 'string' || id.trim() === '' || unitSet.has(id)) return false;
      unitSet.add(id);
      return true;
    })) {
      problems.push('INVALID_INPUT');
    } else {
      if ([...unitSet].some((id) => !seen.has(id))) problems.push('RECOVERY_UNIT_EFFECT_MISSING');
      if ([...seen].some((id) => !unitSet.has(id))) problems.push('RECOVERY_UNIT_EFFECT_UNKNOWN');
    }

    // 版本契约：不一致且未显式声明兼容 → 拒绝（已声明 INVALID_INPUT 的脏输入不再叠加误判）。
    if (versionObj !== undefined &&
        typeof versionObj.checkpointVersion === 'string' && typeof versionObj.currentVersion === 'string' &&
        versionObj.checkpointVersion !== versionObj.currentVersion && versionObj.compatible !== true) {
      problems.push('VERSION_INCOMPATIBLE');
    }
    // 单元边界：未宣告完成 → 拒绝（仍在飞行中的单元不能当已完成恢复）。
    if (unitObj !== undefined && typeof unitObj.unitId === 'string' && unitObj.completed !== true) {
      problems.push('UNIT_INCOMPLETE');
    }

    const unique = Array.from(new Set(problems));
    return {
      canResume: unique.length === 0,
      problems: unique,
      ambiguousEffects: Array.from(new Set(ambiguous)),
    };
  }
}
