/**
 * 进化内核（GEE Kernel v1 · 编排核心，ADR-0008 / EVOLUTION_ARCH_UPGRADE_2026-10）。
 *
 * 把进化闭环从「组合根里的散件拼装」升格为一等公民域的唯一编排器，串起七环：
 *
 *   ① ingest   信号采集：{@link SignalIngestor} 把 production 失败/成功信号分别路由进
 *              失败模式挖掘器（防再犯提案）与相变固化器（组合密度抬升）；
 *   ② expand   档案扩展：{@link ArchiveCurator} 执行「入档 → 复活 → 冻结」三段纪律，
 *              负结果不删除、同工况复现复活并经 {@link EliteReentryDiscovery} 重入候选流；
 *   ③ verify   内层控制器（门禁 + RLVR 可验证奖励）真实评估；
 *   ④ gate     内层准入（多样性闸 + 退火接受 + 覆盖率闸）——语义全部留在内层不旁路；
 *   ⑤ snapshot 晋升前快照（`PromotionLedgerPort`：无快照不晋升，治理不变式）；
 *   ⑥ promote  晋升（组合根注入的 `onPromote`，通常 = `registry.replace`）；
 *   ⑦ observe  `evolution.kernel.*` 观测行 + 体检报告。
 *
 * 关键边界：
 * - **实现既有 `EvolutionController` 端口**——`core/agent.ts` 触发点与 `AttestRuntime`
 *   契约零改动；关掉（`evolutionRlvr.kernel` 缺省 false）即回现状路径。
 * - **晋升裁决权在内层**：本类绝不把未通过门禁/准入的候选改成晋升——本类只对内层
 *   已放行的裁决补齐「快照 → 晋升 → 档案退役」的治理尾巴。
 * - **fail-closed**：任何一环异常只告警（`evolution.kernel.cycle.failed`），绝不连累主任务。
 *
 * @maturity L1 — 缺件降级申报 / 无快照不晋升 / 快照一次与逐条入账 / 信号与蒸馏进报告 / 回滚
 * @maturityEvidence tests/unit/evolutionKernel.test.ts
 */
import type {
Candidate,
EvolutionController,
EvolutionSignalSourcePort,
PromotionLedgerPort,
PromotionVerdict,
SkillRestorePlan
} from '../../contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../contracts/ports/skill/skill.ts';
import { log } from '../util/api/logging.ts';
import type { ArchiveUpdateOutcome } from './archiveCurator.ts';
import { ArchiveCurator } from './archiveCurator.ts';
import type { EliteReentryDiscovery } from './eliteReentryDiscovery.ts';
import type { EvolutionKernelReport } from "./evolutionKernel/evolutionKernelReport.ts";
import type { SignalRouteOutcome } from './signalIngestor.ts';
import { SignalIngestor } from './signalIngestor.ts';
import { SuccessPatternDistiller } from './successPatternDistiller.ts';
export type { EvolutionKernelOptions } from "./evolutionKernel/evolutionKernelOptions.ts";
export type { EvolutionKernelReport } from "./evolutionKernel/evolutionKernelReport.ts";

import type { EvolutionKernelOptions } from "./evolutionKernel/evolutionKernelOptions.ts";

import type { ArchiveFacet } from "./evolutionKernel/archiveFacet.ts";
import type { PromotionAttemptResult } from "./evolutionKernel/promotionAttemptResult.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 零实现档案面（未注入档案端口时的降级路径）。 */
const noopArchiveFacet: ArchiveFacet = {
  update: (): ArchiveUpdateOutcome => ({ archived: 0, revived: 0 }),
  pending: (): number => 0,
};

/** 进化内核：七环编排器（实现既有 EvolutionController 端口）。 */
export class EvolutionKernel implements EvolutionController {
  /** 机读码：入账失败——台账链已断裂（取证/迁移，别当缺配置）。 */
  private static readonly CODE_LEDGER_BROKEN = 'evolution.ledger.broken';

  /** 机读码：入账失败——写盘/锁竞争/磁盘满（非缺配置）。 */
  private static readonly CODE_LEDGER_WRITE_FAILED = 'evolution.ledger.write-failed';

  /** 机读码：晋升已入账但应用失败，且补偿回滚**未**完成（账实可能不一致）。 */
  private static readonly CODE_RESTORE_FAILED = 'evolution.compensation.restore-failed';

  /** 机读码：晋升应用失败（补偿回滚是否成功另见 `restore-failed`）。 */
  private static readonly CODE_APPLY_FAILED = 'evolution.promote.apply-failed';

  /** 任务末自动进化标志（透传内层，真实控制 Agent 是否跑本轮）。 */
  public readonly autoRun: boolean;
  /** 内层控制器（ring ③④ 的裁决权所在）。 */
  private readonly inner: EvolutionController;
  /** 信号源端口。 */
  private readonly signals?: EvolutionSignalSourcePort | undefined;
  /** 信号路由器（ring ①）。 */
  private readonly ingestor: SignalIngestor;
  /** 档案管理员（ring ②；缺档案端口为零实现）。 */
  private readonly curator: ArchiveFacet;
  /** 真实晋升回调。 */
  private readonly onPromote?: ((candidate: Candidate) => void) | undefined;
  /** 晋升台账端口（ring ⑤）。 */
  private readonly ledger?: PromotionLedgerPort | undefined;
  /** 当前技能表读取口。 */
  private readonly skillsProvider?: (() => readonly Skill[]) | undefined;
  /** 还原计划执行口。 */
  private readonly applyRestore?: ((plan: SkillRestorePlan) => void) | undefined;
  /** 执行体转正（ring ⑥；缺省 = 两条转正路径不跑）。 */
  /** 装配缺件降级申报（构造时定死；缺什么如实申报什么）。 */
  private readonly degradedBaseline: readonly string[];
  /** 本轮晋升前落下的快照 seq（无晋升 / 台账缺失为 undefined；体检报告数据源）。 */
  private lastSnapshotSeq: number | undefined;
  /** 本轮执行体转正明细（未装配执行体为 undefined；体检报告数据源）。 */
  /** 最近一轮体检报告。 */
  private lastReport: EvolutionKernelReport | undefined;

  /**
   * @param opts 内层控制器与各环端口（信号源 / 档案 / 重入 / 固化器可缺省，缺件进降级申报）
   */
  public constructor(opts: EvolutionKernelOptions) {
    this.inner = opts.inner;
    this.autoRun = opts.inner.autoRun;
    this.signals = opts.signals;
    this.ingestor = new SignalIngestor({
      failureThreshold: opts.failureThreshold,
      maxFailureRecords: opts.maxFailureRecords,
      // (E1+ 双源) 成功半边进模板蒸馏器：内核装配即启用（缺省只是少一路候选，不影响其它环）。
      distiller: opts.successDistiller ?? new SuccessPatternDistiller(),
    });
    this.curator =
      opts.archive !== undefined
        ? new ArchiveCurator({
            archive: opts.archive,
            reentry: opts.reentry,
            bucketFor: opts.bucketFor,
            maxRecheckAttempts: opts.maxRecheckAttempts,
          })
        : noopArchiveFacet;
    this.onPromote = opts.onPromote;
    this.ledger = opts.ledger;
    this.skillsProvider = opts.skillsProvider;
    this.applyRestore = opts.applyRestore;
    const degraded: string[] = [];
    if (opts.signals === undefined) degraded.push('signal-source:missing');
    if (opts.archive === undefined) degraded.push('candidate-archive:missing');
    if (opts.reentry === undefined) degraded.push('elite-reentry:missing');
    if (opts.ledger === undefined) degraded.push('promotion-ledger:missing');
    // 2026-12-12 CR R4/p10-3：晋升出口与还原出口缺件必须申报——否则台账记 promote、
    // 报告计 promoted、日志称已回滚，而技能表根本没变（degraded 却声称「其他都齐」）。
    if (opts.onPromote === undefined) degraded.push('promote-hook:missing');
    if (opts.applyRestore === undefined) degraded.push('restore-applier:missing');
    this.degradedBaseline = degraded;
  }

  /**
   * 评估单个候选（转发内层门禁；准入只在 `cycle()` 批量路径上）。
   * @param candidate 待评估候选
   * @returns 门禁裁决
   */
  public evaluate(candidate: Candidate): Promise<PromotionVerdict> {
    return this.inner.evaluate(candidate);
  }

  /**
   * 当前预算消耗（转发内层发现引擎）。
   * @returns 已生成候选数与上限
   */
  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return this.inner.budgetUsed();
  }

  /**
   * 最近一轮体检报告（未跑过为 undefined）。
   * @returns 体检报告或 undefined
   */
  public report(): EvolutionKernelReport | undefined {
    return this.lastReport;
  }

  /**
   * 跑一轮七环闭环：①信号 → ②档案/重入 → ③④内层评估 → ⑤⑥晋升 → 档案退役/复活 → ⑦观测。
   * 任何异常只告警并返回空裁决流（fail-closed，绝不连累主任务）。
   * @returns 裁决流（ring ⑤ 的 fail-closed 改写可能把晋升者改为未晋升）
   */
  public async cycle(): Promise<readonly PromotionVerdict[]> {
    try {
      const signals = this.signals !== undefined ? this.signals.collect() : [];
      const routed = this.ingestor.ingest(signals);
      const reentryPending = this.curator.pending();
      // 可变副本：ring ⑤ 的 fail-closed 改写（无台账 → 晋升者改未晋升）发生在裁决流上。
      const verdicts: PromotionVerdict[] = [...(await this.inner.cycle())];
      const promoted = this.applyPromotion(verdicts);
      const archived = this.curator.update(verdicts);
      // ring ⑥ 尾：执行体转正（CRISPR 针对既有技能的定点改进 + 相变固化越阈冻结）。
      // 放在晋升/档案之后：改进与冻结都作用于「本轮已定稿的技能表」，不回冲本轮裁决。
      const report = this.summarize(
        signals.length,
        routed,
        reentryPending,
        verdicts,
        promoted,
        archived,
      );
      this.lastReport = report;
      this.emit(report);
      return verdicts;
    } catch (err) {
      log.warn('evolution.kernel.cycle.failed', { error: String(err) });
      return [];
    }
  }

  /**
   * ring ⑤⑥ 晋升：**无快照不晋升**（治理不变式）。
   *
   * - 台账 / 技能表读取口缺失 ⇒ 本轮所有晋升裁决被 fail-closed 改写为未晋升（理由注明），
   *   绝不静默放行——「评估通过」≠「生效」，生效必须有可还原的快照在前；
   * - 正常路径：本轮首个晋升者之前落一次全量快照（seq 记入体检报告），每个晋升者追加
   *   promote 条目；晋升回调单点失败只告警，不连累其余晋升。
   * @param verdicts 内层裁决流（可能被本方法改写：晋升者 → 未晋升）
   * @returns 实际完成晋升回调的候选数
   */
  private applyPromotion(verdicts: PromotionVerdict[]): number {
    this.lastSnapshotSeq = undefined;
    const promotees = verdicts.filter((v) => v.promoted);
    if (promotees.length === 0) return 0;
    if (this.ledger === undefined || this.skillsProvider === undefined) {
      log.warn('evolution.kernel.ledger.missing', {
        blocked: promotees.length,
        invariant: `无快照不晋升（fail-closed）`,
      });
      for (let i = 0; i < verdicts.length; i++) {
        const verdict = verdicts[i]!;
        if (!verdict.promoted) continue;
        verdicts[i] = {
          ...verdict,
          promoted: false,
          reason: `${String(verdict.reason)}；台账缺失：无快照不晋升（fail-closed 拒绝生效）`,
        };
      }
      return 0;
    }
    let promoted = 0;
    /** 本批补偿状态（只有后面真去回滚、且回滚成功才会变成 `restored`）。 */
    let batchCompensation: 'none' | 'restored' | 'restore-failed' = 'none';
    for (const verdict of promotees) {
      const attempt = this.applyOne(this.ledger, this.skillsProvider, verdict);
      if (attempt.kind === 'promoted') {
        promoted++;
        continue;
      }
      const index = verdicts.indexOf(verdict);
      if (index >= 0) {
        verdicts[index] = { ...verdict, promoted: false, reason: attempt.reason };
      }
      // 补偿回滚会把本批已应用的技能一并还原：中止本批，避免「裁决说晋升、技能已回滚」。
      if (attempt.compensation !== 'none') {
        batchCompensation = attempt.compensation;
        break;
      }
    }
    if (batchCompensation !== 'none') {
      for (const [index, verdict] of verdicts.entries()) {
        if (!verdict.promoted) continue;
        verdicts[index] = {
          ...verdict,
          promoted: false,
          reason: `${String(verdict.reason)}；${EvolutionKernel.batchCompensationNote(batchCompensation)}`,
        };
      }
      promoted = 0;
    }
    return promoted;
  }

  /**
   * 单个晋升者：先入账、再应用；应用失败即补偿回滚（是否成功如实进结果）。
   *
   * 2026-12-12 CR R4/p10-5：入账失败按错误类型分派机读原因——「锁被占/盘满/链断」与
   * 「台账缺失」的处置完全不同，统一说成缺配置会把排障带偏。
   * @param ledger 台账（调用方已确认非 undefined）
   * @param skillsProvider 技能表读取口（调用方已确认非 undefined）
   * @param verdict 待执行晋升的裁决
   * @returns 尝试结果（成功 / 失败 + 归因 + 补偿状态）
   */
  private applyOne(
    ledger: PromotionLedgerPort,
    skillsProvider: () => readonly Skill[],
    verdict: PromotionVerdict,
  ): PromotionAttemptResult {
    try {
      if (this.lastSnapshotSeq === undefined) {
        this.lastSnapshotSeq = ledger.snapshotBefore(skillsProvider());
      }
      // 2026-12-12 CR2 M10：**先入账后应用**。旧顺序（先 onPromote 后 append）在 append
      // 失败时留下「技能表已变、账上无记录」；现按 S3「无台账不生效」反过来做。
      ledger.append({ name: verdict.candidate.skill.name, source: verdict.candidate.source });
    } catch (err) {
      // 2026-11-12 审计 P1（M53）：S3「无台账不生效」此前只防**缺失**台账，不防
      // **追加失败**——append 抛错（断链检出/磁盘失败）时技能表已变而账上无记录。
      // 如实翻转为 promoted:false，保证 verdict 流与账一致。
      const attribution = EvolutionKernel.attributeAppendFailure(err);
      log.warn('evolution.kernel.promote.failed', {
        skill: verdict.candidate.skill.name,
        error: String(err),
        code: attribution.code,
      });
      return {
        kind: 'failed',
        reason: `${String(err)}；[${attribution.code}] ${attribution.hint}`,
        compensation: 'none',
      };
    }
    try {
      this.onPromote?.(verdict.candidate);
    } catch (applyError) {
      const compensation = this.compensate(verdict.candidate.skill.name);
      log.warn('evolution.kernel.promote.failed', {
        skill: verdict.candidate.skill.name,
        error: String(applyError),
        code: compensation === 'restored'
          ? EvolutionKernel.CODE_APPLY_FAILED
          : EvolutionKernel.CODE_RESTORE_FAILED,
      });
      return {
        kind: 'failed',
        reason: EvolutionKernel.applyFailureReason(applyError, compensation),
        compensation,
      };
    }
    return { kind: 'promoted' };
  }

  /**
   * 应用失败后的补偿回滚（**只有真正还原成功才算补偿成功**）。
   * @param skill 应用失败的技能名（观测/告警用）
   * @returns `restored` = 回滚成功且技能表已恢复快照；`restore-failed` = 未恢复（禁止宣称账实一致）
   */
  private compensate(skill: string): 'restored' | 'restore-failed' {
    const snapshotSeq = this.lastSnapshotSeq;
    if (snapshotSeq === undefined || this.applyRestore === undefined) {
      // 没有还原执行口 ⇒ 计划无法落地：此时宣称「已恢复」就是假史实。
      log.warn('evolution.kernel.promote.compensation_unavailable', {
        skill,
        code: EvolutionKernel.CODE_RESTORE_FAILED,
        note: '未装配 applyRestore：应用失败后无法回滚技能表（账实可能不一致）',
      });
      return 'restore-failed';
    }
    try {
      this.rollback(snapshotSeq);
      return 'restored';
    } catch (compensationError) {
      log.warn('evolution.kernel.promote.compensation_failed', {
        skill,
        code: EvolutionKernel.CODE_RESTORE_FAILED,
        error: String(compensationError),
        note: '台账已记录 promote 但技能未应用，且补偿回滚失败（账实可能不一致）',
      });
      return 'restore-failed';
    }
  }

  /**
   * 把**应用失败**分派为可读理由（含机读码；补偿是否成功两种口径不得混用）。
   * @param err 应用异常
   * @param compensation 补偿状态
   * @returns 写进 verdict 的理由
   */
  private static applyFailureReason(
    err: unknown,
    compensation: 'restored' | 'restore-failed',
  ): string {
    return compensation === 'restored'
      ? `${String(err)}；[${EvolutionKernel.CODE_APPLY_FAILED}] 应用失败，已按快照回滚补偿（技能表已恢复快照）`
      : `${String(err)}；[${EvolutionKernel.CODE_RESTORE_FAILED}] 应用失败且补偿回滚未完成：技能表可能停在半应用状态（账实可能不一致，人工核对后重试）`;
  }

  /**
   * 按错误类型分派入账失败的机读归因（缺配置 / 链断 / 写失败三类处置完全不同）。
   * @param err 入账异常
   * @returns 机读码与可行动提示
   */
  private static attributeAppendFailure(err: unknown): {
    readonly code: string;
    readonly hint: string;
  } {
    if (err instanceof AttestError && err.code === ErrorCode.STORAGE_CORRUPT) {
      return {
        code: EvolutionKernel.CODE_LEDGER_BROKEN,
        hint: '台账链已断裂：先运行台账 verify 取证并修复/迁移历史，不要在断链上追加（fail-closed 拒绝生效）',
      };
    }
    return {
      code: EvolutionKernel.CODE_LEDGER_WRITE_FAILED,
      hint: '台账写入失败（锁竞争/磁盘空间/权限，非缺配置）：排查台账目录可写性与并发锁后重试',
    };
  }

  /**
   * 本批补偿的收尾说明（成功/失败两种口径**不得混用**）。
   * @param compensation 本批补偿状态
   * @returns verdict 理由后缀
   */
  private static batchCompensationNote(compensation: 'restored' | 'restore-failed'): string {
    return compensation === 'restored'
      ? '本批已回滚补偿（技能表已恢复快照）'
      : `[${EvolutionKernel.CODE_RESTORE_FAILED}] 本批补偿回滚失败（技能表可能停在半应用状态，账实可能不一致）`;
  }

  /**
   * 回滚到指定快照：台账产出还原计划并由 `applyRestore` 执行（技能表恢复为快照态：
   * 表内 replace、快照外新增者 remove）。**先还原后入链**——回滚条目只在还原成功后落账，
   * 失败时台账不留「没发生的还原」记录。回滚事件由台账自身入链（治理事件不隐身）。
   * @param seq 回滚目标快照的 seq
   * @returns 已执行的还原计划
   * @throws 台账/还原执行口缺失，或台账定位不到快照（seq 非法）时抛错（fail-closed）
   */
  public rollback(seq: number): SkillRestorePlan {
    if (this.ledger === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `晋升台账缺失：无法回滚（Kernel 路径必须装配台账）`);
    }
    if (this.applyRestore === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, `还原执行口缺失：无法回滚（Kernel 路径必须装配 applyRestore）`);
    }
    const plan = this.ledger.rollback(seq, this.applyRestore);
    log.info('evolution.kernel.rollback', { seq: plan.seq, restored: plan.skills.length });
    return plan;
  }

  /**
   * 汇总本轮体检报告（缺件降级如实申报）。
   * @param signalCount 信号数
   * @param routed 信号路由计数
   * @param reentryPending 重入队列长度（评估前）
   * @param verdicts 裁决流
   * @param promoted 晋升数
   * @param archived 档案更新计数
   * @returns 体检报告
   */
  private summarize(
    signalCount: number,
    routed: SignalRouteOutcome,
    reentryPending: number,
    verdicts: readonly PromotionVerdict[],
    promoted: number,
    archived: ArchiveUpdateOutcome,
  ): EvolutionKernelReport {
    return {
      signals: signalCount,
      failures: routed.failures,
      successObservations: routed.successes,
      proposals: this.ingestor.proposals().map((p) => p.summary),
      // (E1+ 双源) 成功侧候选也必须可观测——否则「接了但没人看得见」等于没接。
      workflowTemplates: this.ingestor.workflowTemplateProposals().map((c) => c.asset.name),
      evaluated: verdicts.length,
      promoted,
      snapshotSeq: this.lastSnapshotSeq,
      archived: archived.archived,
      revived: archived.revived,
      reentryPending,
      degraded: this.degradedBaseline,
    };
  }

  /**
   * 输出本轮观测行（观测是尽力而为：任何异常都不连累进化结果）。
   * @param report 体检报告
   * @returns 无返回值（void）
   */
  private emit(report: EvolutionKernelReport): void {
    try {
      log.info('evolution.kernel.cycle', { ...report });
      if (report.degraded.length > 0) {
        log.warn('evolution.kernel.degraded', { degraded: report.degraded });
      }
    } catch {
      // 观测失败不影响进化结果（fail-closed 旁路）
    }
  }
}
