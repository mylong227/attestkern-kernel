import type { Candidate, CandidateArchivePort, EvolutionController, EvolutionSignalSourcePort, PromotionLedgerPort, SkillRestorePlan } from "../../../contracts/ports/runtime/evolution.ts";
import type { Skill } from '../../../contracts/ports/skill/skill.ts';
import type { EliteReentryDiscovery } from "../eliteReentryDiscovery.ts";
import { SuccessPatternDistiller } from "../successPatternDistiller.ts";

/** 进化内核选项。 */
export interface EvolutionKernelOptions {
  /** 内层控制器（发现 → 门禁 → RLVR → 准入 → 覆盖率闸；即既有 `RlvrEvolutionController`）。 */
  readonly inner: EvolutionController;
  /** 信号源端口（ring ①；缺省 = 无信号，退化申报进 `degraded`）。 */
  readonly signals?: EvolutionSignalSourcePort | undefined;
  /** 候选档案端口（ring ②；缺省 = 不入档，退化申报进 `degraded`）。 */
  readonly archive?: CandidateArchivePort | undefined;
  /** 精英重入发现引擎（ring ② 的候选流注入面；缺省 = 无重入通道）。 */
  readonly reentry?: EliteReentryDiscovery | undefined;
  /** 相变固化器端口（成功组合密度去向；缺省 = 只统计不观测）。 */
  /** 真实晋升回调（ring ⑥；组合根注入，通常 = registry.replace + 观测行）。 */
  readonly onPromote?: ((candidate: Candidate) => void) | undefined;
  /**
   * 晋升台账端口（ring ⑤）：Kernel 路径下**必需**——治理不变式「无快照不晋升」，
   * 缺失时本轮所有晋升裁决被 fail-closed 改写为未晋升（如实申报，绝不静默放行）。
   */
  readonly ledger?: PromotionLedgerPort | undefined;
  /** 当前技能表读取口（ring ⑤ 快照的数据源；与 `ledger` 成对注入）。 */
  readonly skillsProvider?: (() => readonly Skill[]) | undefined;
  /** 还原计划执行口（`rollback()` 用；组合根注入具体注册表的 replace+remove 语义）。 */
  readonly applyRestore?: ((plan: SkillRestorePlan) => void) | undefined;
  /** 工况桶键派生（ring ②；缺省 = 候选来源算子前缀，透传档案管理员）。 */
  readonly bucketFor?: ((candidate: Candidate) => string) | undefined;
  /** 失败提案升格阈值（默认 3，透传信号路由器）。 */
  readonly failureThreshold?: number | undefined;
  /** 同一候选复活复核次数上限（默认 3；超限退役停复活，透传档案管理员）。 */
  readonly maxRecheckAttempts?: number | undefined;
  /** 失败记录累积上限（默认 512；透传信号路由器）。 */
  readonly maxFailureRecords?: number | undefined;
  /** 成功侧蒸馏器（E1+ 双源的成功半边；缺省 = 用默认阈值的新实例）。 */
  readonly successDistiller?: SuccessPatternDistiller | undefined;
  /**
   * ring ⑥ 执行体转正（休眠执行体：CRISPR 定点改进 + 相变固化越阈冻结）：
   * 组合根注入；缺省 = 两条转正路径不跑（如实申报进 `degraded`）。
   */
}
