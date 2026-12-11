import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { TestCommandRunner } from "../../../contracts/ports/runtime/testCommandRunner.ts";

/** 协调器构造参数。 */
export interface LongHorizonCoordinatorOptions {
  /** 工作区根（状态件只能落在这里）。 */
  readonly workspaceRoot: string;
  /** 沙箱端口（可选）：验证命令执行前先过沙箱。 */
  readonly sandbox?: SandboxPort | undefined;
  readonly verificationRunner?: TestCommandRunner | undefined;
  /** 进程环境（缺省 `process.env`；测试可注入）。 */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** 可注入时钟（测试用；缺省 `Date.now`）。 */
  readonly now?: (() => number) | undefined;
}
