import { ToolGate as ExecutionGate, type ToolGateOptions } from '../core/toolGate.ts';
import { ToolIntentPolicy } from '../util/toolIntentPolicy.ts';
import { log } from '../util/logger.ts';

export {
  ApprovalSuspendedError, FAIL_CLOSED_ELEVATED_SANDBOX, MUTATING_TOOLS, REPO_MAP_INVALIDATING_TOOLS,
  type ToolGateOptions, type ToolGatePort,
} from '../core/toolGate.ts';

/** 公开入口保留旧构造签名，始终向执行器提供意图策略。 */
export class ToolGate extends ExecutionGate {
  public constructor(options: ToolGateOptions) {
    super({ ...options, intentPolicy: options.intentPolicy ?? new ToolIntentPolicy() }, log);
  }
}
