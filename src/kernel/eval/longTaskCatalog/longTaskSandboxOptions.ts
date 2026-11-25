import type { LongTaskSpec } from "./longTaskSpec.ts";

/** 沙箱构造参数。 */
export interface LongTaskSandboxOptions {
  /** 任务定义。 */
  readonly spec: LongTaskSpec;
  /** fixture 根目录（`scripts/eval/long-tasks/fixtures`）。 */
  readonly fixturesRoot: string;
  /** 临时仓库的父目录（每次运行在其下 mkdtemp）。 */
  readonly rootDir: string;
  /** 是否初始化 git（缺省 true；self-check 不跑 agent 时可关，便于受限环境）。 */
  readonly initGit?: boolean;
}
