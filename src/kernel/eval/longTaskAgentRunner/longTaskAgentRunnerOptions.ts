import type { LongTaskSpec } from '../longTaskCatalog/longTaskSpec.ts';
import type { LongTaskAgent } from "./longTaskAgent.ts";

/** runner 选项。 */
export interface LongTaskAgentRunnerOptions {
  /** 任务定义。 */
  readonly specs: readonly LongTaskSpec[];
  /** 任务目录（含 fixtures / verifiers）。 */
  readonly tasksDir: string;
  /** 临时父目录（每次运行一个隔离仓）。 */
  readonly rootDir: string;
  /** agent 运行器。 */
  readonly agent: LongTaskAgent;
  readonly verify?: (
    spec: LongTaskSpec, workspaceRoot: string, verifierPath: string,
  ) => Promise<{ readonly ok: boolean; readonly output: string }>;
  /** 每任务运行次数（缺省 1）。 */
  readonly k?: number;
  /** 超时倍率（缺省 1）。 */
  readonly timeoutScale?: number;
  /** 覆盖任务声明的回合 token 预算（预算敏感性实验用；缺省用 `spec.maxTokens`）。 */
  readonly maxTokensOverride?: number | undefined;
  /** 保留隔离仓（排障用；缺省清理）。 */
  readonly keepSandboxes?: boolean;
  /** 逐次运行回调（进度/日志用）。 */
  readonly onRun?: ((info: { readonly id: string; readonly runIndex: number; readonly ok: boolean }) => void) | undefined;
}
