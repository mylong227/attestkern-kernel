import { StepRunner as CoreStepRunner } from '../core/stepRunner.ts';
import type { StepRunnerDeps } from '../core/stepTypes/stepRunnerDeps.ts';
import { LegacyStepBindings } from './legacyStepBindings.ts';

export type { StepOutcome, StepRunnerDeps } from '../core/stepRunner.ts';

/** /runtime 的兼容构造器。旧宿主迁离单参数签名后连同 LegacyStepBindings 移除。 */
export class StepRunner extends CoreStepRunner {
  public constructor(input: StepRunnerDeps);
  /** @internal 仅供内核回合装配使用。 */
  public constructor(...args: ConstructorParameters<typeof CoreStepRunner>);
  public constructor(...args: [StepRunnerDeps] | ConstructorParameters<typeof CoreStepRunner>) {
    super(...(args.length === 1 ? LegacyStepBindings.bind(args[0]) : args));
  }
}
