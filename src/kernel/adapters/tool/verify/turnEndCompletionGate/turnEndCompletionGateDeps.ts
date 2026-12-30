import type { VerificationBudget } from '../verificationBudget.ts';
import type { VerificationDispatch } from '../../../../../contracts/ports/runtime/verificationDispatch.ts';
import type { TestCommandRunner } from "../../../../../contracts/ports/runtime/testCommandRunner.ts";
import { SelfVerifyPolicy } from "../selfVerifyPolicy.ts";

/** 构造依赖。 */
export interface TurnEndCompletionGateDeps {
  readonly budget?: VerificationBudget | undefined;
  /** 验证策略（命令 / 超时 / 输出与摘要上限）。 */
  readonly policy: SelfVerifyPolicy;
  /** 工作区根（命令的 cwd）。 */
  readonly workspaceRoot: string;
  readonly observeRevision?: ((signal?: AbortSignal) => Promise<string | undefined>) | undefined;
  /** 由运行时注入的受控命令执行器。 */
  readonly runner: TestCommandRunner;
  readonly dispatch?: VerificationDispatch;
  /** 进程环境（缺省 `process.env`；可注入）。 */
  readonly env?: NodeJS.ProcessEnv | undefined;
}
