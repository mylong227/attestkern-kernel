import type { FailureRecord } from "./failurePatternMiner/failureRecord.ts";
export type { AdoptedImprovement } from "./failurePatternMiner/adoptedImprovement.ts";
export type { FailureRecord } from "./failurePatternMiner/failureRecord.ts";
export type { FailureSignature } from "./failurePatternMiner/failureSignature.ts";
export type { ImprovementProposal } from "./failurePatternMiner/improvementProposal.ts";

import type { FailureSignature } from "./failurePatternMiner/failureSignature.ts";
import type { ImprovementProposal } from "./failurePatternMiner/improvementProposal.ts";
import type { AdoptedImprovement } from "./failurePatternMiner/adoptedImprovement.ts";

/**
 * 失败模式挖掘器：签名聚类 → 提案 → 采纳台账。
 */
export class FailurePatternMiner {
  /** 提案升格的频率阈值（默认 3：同签名 ≥3 次即值得防再犯）。 */
  private readonly frequencyThreshold: number;
  /** 已采纳台账（按采纳顺序）。 */
  private readonly ledger: AdoptedImprovement[] = [];

  /**
   * @param frequencyThreshold 提案升格阈值（默认 3）
   */
  public constructor(frequencyThreshold = 3) {
    this.frequencyThreshold = Math.max(1, Math.floor(frequencyThreshold));
  }

  /**
   * 挖掘：聚类失败记录并升格高频签名为改进提案（按频次降序 → 首现序，确定性）。
   * @param records 失败记录流
   * @returns 全部签名（含未达阈值）与升格提案
   */
  public mine(records: readonly FailureRecord[]): {
    signatures: readonly FailureSignature[];
    proposals: readonly ImprovementProposal[];
  } {
    const clusters = new Map<string, { count: number; samples: string[]; order: number }>();
    for (const r of records) {
      const key = `${r.kind} × ${this.domainOf(r.location)}`;
      const entry = clusters.get(key) ?? { count: 0, samples: [], order: clusters.size };
      entry.count += 1;
      if (entry.samples.length < 2) entry.samples.push(r.location);
      clusters.set(key, entry);
    }
    const signatures = [...clusters.entries()]
      .map(([key, v]) => ({ key, count: v.count, samples: v.samples }))
      .sort((a, b) => b.count - a.count);
    const proposals = signatures
      .filter((s) => s.count >= this.frequencyThreshold)
      .map((s): ImprovementProposal => ({
        signatureKey: s.key,
        occurrences: s.count,
        summary: `「${String(s.key)}」失败 ${String(s.count)} 次：建议以机械门禁/检测器/清单判据防再犯（样本：${String(s.samples.join(`、`))}）`,
      }));
    return { signatures, proposals };
  }

  /**
   * 登记采纳：提案落地后凭证据（提交哈希/门禁项名）入台账。
   * @param proposal 被采纳的提案
   * @param evidence 采纳证据（可追溯：commit 哈希或门禁项名）
   * @returns 台账条目
   */
  public adopt(proposal: ImprovementProposal, evidence: string): AdoptedImprovement {
    const entry: AdoptedImprovement = {
      signatureKey: proposal.signatureKey,
      summary: proposal.summary,
      evidence,
    };
    this.ledger.push(entry);
    return entry;
  }

  /**
   * 已采纳台账（≥1 条即满足 H3 的「改进被采纳」验收）。
   * @returns 台账只读视图
   */
  public adoptedLedger(): readonly AdoptedImprovement[] {
    return this.ledger;
  }

  /**
   * 失败位置 → 域（首个路径段；无斜杠取首段词）。
   * @param location 失败位置（文件路径或用例名）
   * @returns 域键（截断到 40 字符）
   */
  private domainOf(location: string): string {
    const normalized = location.split('\\').join('/');
    // 结构不可达：String.split 恒返回至少一个元素（空串也算），`?? normalized` 只是收窄。
    /* v8 ignore next */
    const first = normalized.split('/')[0] ?? normalized;
    return first.slice(0, 40);
  }
}
