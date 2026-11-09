import type { ReceiptSignature } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { AatReliabilitySummary } from '../../contracts/ports/receipts/aat.ts';
import type { ReceiptSigner } from '../receipts/receiptChain.ts';
import type { TrustStore } from '../receipts/auditPack.ts';
import { EnvelopeSignature, type EnvelopeSignatureVerdict } from '../receipts/envelopeSignature.ts';
import { AbMetrics, type AbRun } from './abMetrics.ts';

/** 注入/记忆的子报告。 */
export interface ReliabilityInjection {
  readonly recall: number;
  readonly falsePositiveRate: number;
  readonly sampleSize: number;
}

export interface ReliabilityMemory {
  readonly recallAtK: number;
  readonly mrr: number;
  readonly sampleSize: number;
}

/** 构建输入。 */
export interface ReliabilityInput {
  readonly runs: readonly AbRun[];
  readonly injection?: ReliabilityInjection | undefined;
  readonly memory?: ReliabilityMemory | undefined;
  /** 失败分类计数（键为分类名，值为次数）。 */
  readonly failureTaxonomy?: Readonly<Record<string, number>> | undefined;
}

/**
 * 运行级可靠性报告（可直接签名/复核；`pass^k` 为 τ-bench 口径）。
 *
 * 诚实边界：报告只汇总**传入的 run**；样本不足时 `sampleSize` 如实为小，不补零、不外推。
 */
export interface ReliabilityReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly sampleSize: number;
  readonly passAt1: number;
  readonly passAtK: boolean;
  readonly passAllK: boolean;
  readonly tokens: number;
  readonly wallMs: number;
  readonly tokensPerSolved: number | null;
  readonly injection?: ReliabilityInjection | undefined;
  readonly memory?: ReliabilityMemory | undefined;
  readonly failureTaxonomy?: Readonly<Record<string, number>> | undefined;
}

/** 已签名报告。 */
export interface SignedReliabilityReport {
  readonly report: ReliabilityReport;
  readonly signature: ReceiptSignature;
}

/** 可靠性报告构建/签名/复核（纯逻辑 + EnvelopeSignature）。 */
export class ReliabilityReports {
  private constructor() {}

  /**
   * 构建报告。
   * @param input run 与子报告。
   * @param now 生成时间（测试注入）。
   * @returns 不可变报告。
   */
  public static build(input: ReliabilityInput, now: Date = new Date()): ReliabilityReport {
    const summary = AbMetrics.summarize(input.runs);
    return {
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      sampleSize: summary.runs,
      passAt1: summary.passAt1,
      passAtK: summary.passAtK,
      passAllK: summary.passAllK,
      tokens: summary.tokens,
      wallMs: summary.wallMs,
      tokensPerSolved: summary.tokensPerSolved,
      ...(input.injection !== undefined ? { injection: input.injection } : {}),
      ...(input.memory !== undefined ? { memory: input.memory } : {}),
      ...(input.failureTaxonomy !== undefined
        ? { failureTaxonomy: input.failureTaxonomy }
        : {}),
    };
  }

  /**
   * JCS SHA-256 摘要。
   * @param report 报告。
   * @returns 小写十六进制。
   */
  public static digest(report: ReliabilityReport): string {
    return EnvelopeSignature.digest(report);
  }

  /**
   * 投影为 AAT lifecycle 摘要（`exportAat` 使用）。
   * @param report 报告。
   * @returns AAT 摘要。
   */
  public static summaryForAat(report: ReliabilityReport): AatReliabilitySummary {
    return {
      generatedAt: report.generatedAt,
      sampleSize: report.sampleSize,
      passAt1: report.passAt1,
      passAtK: report.passAtK,
      passAllK: report.passAllK,
      tokensPerSolved: report.tokensPerSolved,
      digest: ReliabilityReports.digest(report),
    };
  }

  /**
   * 签名报告。
   * @param report 报告。
   * @param signer 回执签名器（与审计包同一约定）。
   * @returns 已签名报告。
   */
  public static async sign(
    report: ReliabilityReport,
    signer: ReceiptSigner,
  ): Promise<SignedReliabilityReport> {
    return { report, signature: await EnvelopeSignature.sign(report, signer) };
  }

  /**
   * 复核签名。
   * @param signed 已签名报告。
   * @param trustStore 信任根。
   * @returns 验签结论。
   */
  public static verify(
    signed: SignedReliabilityReport,
    trustStore: TrustStore | undefined,
  ): EnvelopeSignatureVerdict {
    return EnvelopeSignature.verify(signed.report, signed.signature, trustStore);
  }
}
