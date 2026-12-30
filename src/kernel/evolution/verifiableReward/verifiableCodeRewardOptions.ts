import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { CodeCandidate } from "../rlvrLoop.ts";

/** 代码级可验证奖励的公共选项（`verifiableRewardForCode` / `verifiableVerdictForCode` 共用）。 */
export interface VerifiableCodeRewardOptions {
  /** 工作目录抽取器（可选；缺省继承当前进程 cwd）。 */
  readonly executeVerification?: ((command: string) => Promise<boolean | undefined>) | undefined;
  readonly cwdFor?: (candidate: CodeCandidate) => string | undefined;
  /** 命令中的代码路径占位符（默认 `%CODE_FILE%`）。 */
  readonly codeFileToken?: string;
  /**
   * 临时代码文件的扩展名（默认 `.ts`）。必须与验证命令的语言匹配：
   * `npx tsc --noEmit %CODE_FILE%` 用默认 `.ts`；`node --check %CODE_FILE%` 验证 JS 代码传 `.js`。
   */
  readonly codeFileExtension?: string | undefined;
  /**
   * 执行沙箱（可选，2026-11-07 审计 P1-5）：验证命令会真实执行模型生成的候选代码。
   * 缺省用 `PolicySandbox` 的策略地板（黑名单 + 工作区白名单，**不是** OS 隔离）；
   * 需要内核级隔离时注入 landlock / bwrap / Windows 原生等 `SandboxPort` 实现。
   */
  readonly sandbox?: SandboxPort | undefined;
}
