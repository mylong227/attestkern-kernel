/**
 * RLVR 进化闭环配置（**单一形状**）。
 *
 * 2026-11-07 审计 P2：`FileConfig` 与 `OmniHarnessConfig` 各手写一份内联对象类型，
 * 已经漂移（前者缺 `verifyCodeFileExtension`）。收成一处后，配置文件面与运行配置面
 * 不可能再出现「同名配置少一个旋钮」的静默缺口。
 */
export interface EvolutionRlvrConfig {
  /** 启用开关（缺省 false；零破坏）。 */
  readonly enabled?: boolean | undefined;
  /** 发现预算上限（默认 12）。 */
  readonly maxCandidates?: number | undefined;
  /** 每 prompt 采样数（默认 8）。 */
  readonly samplesPerPrompt?: number | undefined;
  /** RLVR 最低保留阈值（默认 0：仅保留 reward>0 的绿样本）。 */
  readonly minReward?: number | undefined;
  /** 候选代码验证命令（含 `%CODE_FILE%` 占位符）。缺省则奖励恒 0（安全旁路）。 */
  readonly verifyCommand?: string | undefined;
  /** 验证临时文件扩展名（默认 `.ts`；`node --check` 验证 JS 代码须传 `.js`）。 */
  readonly verifyCodeFileExtension?: string | undefined;
  /** 门禁须超过基线的最小增益（默认 0.05）。 */
  readonly minGain?: number | undefined;
  /** 任务末自动跑一轮（默认 false）。 */
  readonly autoRun?: boolean | undefined;
  /** 启用 `EvolutionKernel` 七环编排（缺省 false = 现状路径；ADR-0008）。 */
  readonly kernel?: boolean | undefined;
  /** （Kernel 路径）晋升台账落盘目录（默认 `.omniharness/evolution`）。 */
  readonly ledgerDir?: string | undefined;
  /** （Kernel 路径）候选档案每工况桶保留精英上限（默认 4）。 */
  readonly archiveMaxPerBucket?: number | undefined;
}
