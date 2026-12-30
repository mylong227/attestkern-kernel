import type { ModelPort } from "../../../contracts/ports/model/model.ts";
import type { Candidate, DiscoveryEngine } from "../../../contracts/ports/runtime/evolution.ts";
import type { MoireOptions } from '../../../contracts/ports/skill/moireOptions.ts';
import type { Skill } from '../../../contracts/ports/skill/skill.ts';
import type { BenchmarkFn } from "../failClosedEvolutionGate.ts";
import { PromotionAdmission } from "../promotionAdmission.ts";

/** 构造选项。 */
export interface RlvrEvolutionOptions {
  /** 候选技能池（供燧-1 组合发现；注入 `discovery` 时仅作回退声明，不参与构造）。 */
  readonly skills: readonly Skill[];
  /**
   * （GEE Kernel v1）发现引擎覆盖注入：缺省照旧内部构造 {@link TwistDiscoveryEngine}
   * （零行为变更）；Kernel 路径注入「精英重入 + 实读技能源」的复合发现引擎。
   */
  readonly discovery?: DiscoveryEngine | undefined;
  /** 莫尔组合算子（通常注入 skillRegistry.composeByTwist）。 */
  readonly compose: (a: Skill, b: Skill, opts?: MoireOptions) => Skill;
  /** 代码采样模型（生成 RLVR 候选代码变体）。 */
  readonly model: ModelPort;
  /** 发现预算上限（默认 12）。 */
  readonly maxCandidates?: number | undefined;
  /** 每 prompt 采样数（默认 8）。 */
  readonly samplesPerPrompt?: number | undefined;
  /** RLVR 最低保留阈值（默认 0：仅保留 reward>0 的绿样本）。 */
  readonly minReward?: number | undefined;
  /**
   * 候选代码验证命令（含 `%CODE_FILE%` 占位符，运行时会替换为临时文件路径）。
   * 如 `npx tsc --noEmit %CODE_FILE%`。缺省则 RLVR 奖励恒 0（无样本进回放，fail-closed 安全）。
   */
  readonly verifyCommand?: string | undefined;
  readonly executeVerification?: ((command: string) => Promise<boolean | undefined>) | undefined;
  /**
   * 验证临时文件的扩展名（默认 `.ts`，透传 `verifiableVerdictForCode`）。
   * 必须与验证命令的语言匹配：`node --check %CODE_FILE%` 验证 JS 代码须传 `.js`
   * （Node 22.18 起才默认解析 `.ts`，扩展名错配会得到与代码质量无关的假红）。
   */
  readonly verifyCodeFileExtension?: string | undefined;
  /** 能力场边长（透传燧-1）。 */
  readonly fieldSize?: number | undefined;
  /** 门禁基准（skill 级 0..1；缺省 fail-closed 0 → 无候选晋升，安全旁路）。 */
  readonly gateBenchmark?: BenchmarkFn | undefined;
  /** 门禁须超过基线的最小增益（默认 0.05，透传 `FailClosedEvolutionGate`）。 */
  readonly minGain?: number | undefined;
  /**
   * 晋升准入器（多样性闸 + 退火接受 + 失败模式挖掘）。缺省构造保守默认
   * （`DiversityGuard` 指纹配额 2 / `AnnealedAcceptance` 种子 20260913 / 挖掘阈值 3）。
   */
  readonly admission?: PromotionAdmission | undefined;
  /**
   * 势函数覆盖率下限（默认 {@link COVERAGE_THRESHOLD} = 0.6）：本轮的 RLVR 判定覆盖率低于
   * 该线即**整轮不晋升**（fail-closed 保守处理；诚实降级口径见 `honestNote`）。
   */
  readonly minCoverage?: number | undefined;
  /**
   * （GEE Kernel v1 · S4）级联评估开关（默认 false = 现状逐行为等价）：
   * 开则 RLVR 奖励先过 `CascadeReward` 零成本静态预检，不过即短路（不 spawn verifyCommand）；
   * 静态否决记 `static-fail:<规则>` 且 `verifiable=false`——真实命令没跑过，不得冒充验过。
   */
  readonly cascade?: boolean | undefined;
  /**
   * （GEE Kernel v1 · S5）覆盖率分桶开关（默认 false = 全局口径，逐行为等价）：
   * 开则覆盖率按工况桶记账、闸取**最差桶**（`BucketedCoverageMeter`）——健康均匀样本集上
   * 与全局口径同判，拥挤工况不再被平均值掩盖；阈值仍沿用 {@link COVERAGE_THRESHOLD}。
   */
  readonly bucketedCoverage?: boolean | undefined;
  /** 晋升回调。 */
  readonly onPromote?: ((candidate: Candidate) => void) | undefined;
  /** 任务末自动进化（默认 false）。 */
  readonly autoRun?: boolean | undefined;
}
