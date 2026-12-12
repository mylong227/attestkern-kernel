import type { Skill } from "../../../skill/skill.ts";
import type { PromotionLedgerEntry } from "./promotionLedgerEntry.ts";
import type { PromotionLedgerVerifyReport } from "./promotionLedgerVerifyReport.ts";
import type { PromotionRecord } from "./promotionRecord.ts";
import type { SkillRestorePlan } from "./skillRestorePlan.ts";

/**
 * 晋升台账端口（GEE Kernel ⑤ snapshotBefore 环 + 第七环「回滚」的存储面）。
 *
 * 治理不变式（ADR-0008 / 目标架构 S3）：**无快照不晋升**——晋升前必须先落快照，
 * 台账因此把「系统变成了什么样」与「账上记了什么」钉成恒等（UCE 公理 Ω-2）。
 *
 * 实现须：append-only（已落条目永不改写）、哈希链防篡改、确定性（同操作序列恒同链）。
 */
export interface PromotionLedgerPort {
  /**
   * 晋升前快照：把当前技能表**全量**入链（深拷贝，此后外部改动不影响快照）。
   * @param skills 当前技能表（如 `SkillPort.list()`）
   * @returns 该快照条目的 seq（回滚时的定位锚点）
   */
  snapshotBefore(skills: readonly Skill[]): number;
  /**
   * 追加晋升记录。
   * @param promotion 晋升记录（技能名 + 来源）
   * @returns 该条目的 seq
   */
  append(promotion: PromotionRecord): number;
  /**
   * 还原到指定快照：定位 `seq` 处（或其之前最近）的 snapshot 条目，产出还原计划，
   * 并把本次回滚本身作为 `rollback` 条目入链（治理事件不隐身）。
   *
   * **顺序契约（账实一致）**：实现必须**先**执行 `apply(plan)`（真正还原技能表），
   * **成功之后**才把 `rollback` 条目入链；`apply` 抛错时**不得**留下回滚条目——
   * 否则台账记了一次没发生的还原，`verify()` 依然绿，治理台会把假史实展示给运维。
   * @param seq 回滚目标快照的 seq
   * @param apply 可选的还原执行口（由组合根注入；缺省 = 只产出计划，入链顺序由调用方负责）
   * @returns 还原计划（目标技能表全量深副本）
   * @throws 定位不到快照（seq 非法 / 链中无 snapshot）时抛错（fail-closed，绝不静默空还原）；
   *   `apply` 抛错时原样上抛且**不入链**
   */
  rollback(seq: number, apply?: (plan: SkillRestorePlan) => void): SkillRestorePlan;
  /**
   * 链完整性校验（重算全链哈希比对）。
   * @returns 完整性报告
   */
  verify(): PromotionLedgerVerifyReport;
  /**
   * 列出全部条目（**注册序**）。
   *
   * 为什么要进端口：治理台（F2）必须**逐行**展示并能**独立复核**每条记录——只有整链
   * `verify()` 的结论抄不动这件事（"第几条坏了"是运维第一问）。清单是只读面，
   * 不含写入语义，故与 `verify()` 同层。
   * @returns 台账条目（只读；实现须回传副本，调用方改动不得影响台账内部状态）
   */
  list(): readonly PromotionLedgerEntry[];
}
