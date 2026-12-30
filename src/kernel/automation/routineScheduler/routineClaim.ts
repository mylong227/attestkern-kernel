import { isDeepStrictEqual } from 'node:util';
import type { Routine } from '../../../contracts/ports/schedule/routine.ts';

/** 认领时的不可变快照。派发前撤销认领时还原原有尝试记录。 */
export class RoutineClaim {
  public constructor(private readonly before: Routine, public readonly leased: Routine) {}

  /** 配置变更撤销旧租约，即使之后恢复相同配置也不能复活旧认领。 */
  public static sameDefinition(left: Routine, right: Routine): boolean {
    return left.name === right.name && (left.scope ?? 'daemon') === (right.scope ?? 'daemon')
      && left.id === right.id && left.createdAt === right.createdAt && (left.enabled ?? true) === (right.enabled ?? true)
      && left.prompt === right.prompt && left.modelAdapter === right.modelAdapter && isDeepStrictEqual(left.schedule, right.schedule);
  }

  /** 派发、续租和提交必须针对同一版本、同一次尝试。 */
  public matches(current: Routine): boolean {
    return current.enabled !== false && current.leaseId === this.leased.leaseId
      && current.definitionId === this.leased.definitionId
      && current.attemptId === this.leased.attemptId && RoutineClaim.sameDefinition(current, this.leased);
  }

  /** 仅在本次认领尚未进入执行回调时调用。 */
  public release(current: Routine): Routine {
    const same = current.definitionId === this.leased.definitionId;
    return {
      ...current, leaseId: undefined, leaseUntil: undefined, attemptId: undefined, attemptDefinitionId: undefined,
      lastAttempt: same ? this.before.lastAttempt : undefined, attemptCount: same ? this.before.attemptCount : undefined,
      occurrenceId: same ? this.before.occurrenceId : undefined, idempotencyKey: same ? this.before.idempotencyKey : undefined,
    };
  }
}
