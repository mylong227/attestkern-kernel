import type { TestRunOutcome } from '../../../contracts/ports/runtime/testRunOutcome.ts';
import type { VerifyCommandOutcome } from '../../util/api/verifyCommand.ts';

/** `verify()` 结果（在通用命令结果上补充命令文本）。 */
export interface LongHorizonVerifyResult extends VerifyCommandOutcome {
  /** 实际执行的命令；未配置时为空串。 */
  readonly command: string;
  readonly confirmedTests?: NonNullable<TestRunOutcome['confirmedTests']>;
  readonly denied?: boolean;
}
