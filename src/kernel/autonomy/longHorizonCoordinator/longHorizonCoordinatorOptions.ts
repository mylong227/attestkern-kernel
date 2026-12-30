import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { CompletionGate } from '../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { PreCompletionChecklistDeps } from '../preCompletionChecklist/preCompletionChecklistDeps.ts';
import type { TestCommandRunner } from "../../../contracts/ports/runtime/testCommandRunner.ts";

/** 协调器构造参数。 */
export interface LongHorizonCoordinatorOptions {
  readonly withBudget?: CompletionGate['withBudget'];
  readonly observeRevision?: CompletionGate['observeRevision'];
  readonly evidence?: PreCompletionChecklistDeps['evidence'];
  /** 工作区根（状态件只能落在这里）。 */
  readonly workspaceRoot: string;
  /** 沙箱端口（可选）：验证命令执行前先过沙箱。 */
  readonly sandbox?: SandboxPort | undefined;
  readonly verificationRunner?: TestCommandRunner | undefined;
  /**
   * 生效环境（必填；阶段4-d-5 起 core 不再缺省读进程 env——Agent 传注入的环境快照，
   * 测试注入独立环境表）。
   */
  readonly env: NodeJS.ProcessEnv;
  /** 可注入时钟（测试用；缺省 `Date.now`）。 */
  readonly now?: (() => number) | undefined;
}
