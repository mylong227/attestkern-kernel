import type { AatReliabilitySummary } from '../../../contracts/ports/receipts/aat/aatReliabilitySummary.ts';
import type { TrustStore } from '../../receipts/auditPack/trustStore.ts';
import { EnvelopeSignature, type EnvelopeSignatureVerdict } from "../../receipts/envelopeSignature.ts";
import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import { AbMetrics } from "../abMetrics.ts";
import type { ReliabilityReport } from "../reliabilityReport.ts";
import type { ReliabilityInput } from "./reliabilityInput.ts";
import type { SignedReliabilityReport } from "./signedReliabilityReport.ts";

/** 可靠性报告构建/签名/复核（纯逻辑 + EnvelopeSignature）。 */
export class ReliabilityReports {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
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
      ...(input.timeHorizon !== undefined ? { timeHorizon: input.timeHorizon } : {}),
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
