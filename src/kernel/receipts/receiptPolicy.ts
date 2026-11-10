/**
 * 回执保留期 / 跨 agent 绑定 / 见证人 quorum 的策略层（2026-11-08 闭环）。
 *
 * 这三个语义不属于「链结构」本身：`AuditPacks.verify` 只负责链/签名/锚定，
 * 本类在它的结论上追加**部署策略**判据：
 *  - retentionUntil：保留承诺是否已过期（或要求必须声明）；
 *  - counterpartyBinding.envelopeHash：委托信封是否与调用方期望一致；
 *  - witnessQuorum：同一载荷的**不同 TSA 签名者**是否达到阈值（多见证人）。
 *
 * fail-closed：策略问题进入 `problems[]` 并压 `ok`/`compliant`，不靠调用方另读日志。
 */
import type {
  AuditPack,
  AuditPackExpectation,
  AuditPackVerdict,
  ReceiptProblem,
  ReceiptProblemCode,
} from '../../contracts/ports/receipts/auditPack.ts';
import type { TrustStore } from './auditPack.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary.ts';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import { AuditPacks } from './auditPack.ts';
import { Jcs } from './jcs.ts';
import { Rfc3161Verifier } from './anchors/rfc3161Verifier.ts';
import type { Rfc3161TrustInput } from './anchors/rfc3161Verifier.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 见证人 quorum 配置。 */
export interface ReceiptWitnessQuorum {
  /** 需要的不同 TSA 签名者数量（按 signerFingerprint 去重）。 */
  readonly threshold: number;
  /** 每个见证人的 TSA 信任输入（复核方带外固定）。 */
  readonly trusts: readonly Rfc3161TrustInput[];
}

/** 策略选项。 */
export interface ReceiptPolicyOptions {
  /** 复核基准时刻（缺省 `new Date()`）。 */
  readonly now?: Date | undefined;
  /** 是否要求每条回执都声明 retentionUntil（缺省 false）。 */
  readonly requireRetention?: boolean | undefined;
  /** 期望的 counterparty envelopeHash（给出时逐条比对）。 */
  readonly expectedCounterpartyEnvelopeHash?: string | undefined;
  /** 多见证人 quorum（给出时逐条检查）。 */
  readonly witnessQuorum?: ReceiptWitnessQuorum | undefined;
  /**
   * TSA 信任输入（2026-11-11 审计 P2：此前未透传给 `AuditPacks.verify` 的第四参——
   * 带 RFC 3161 锚定的包 compliant 恒 false，锚定永远停在 `ANCHOR_UNTRUSTED`）。
   * 给出时结构层锚定结论即为真验证结果。
   */
  readonly anchorTrust?: Rfc3161TrustInput | undefined;
}

/**
 * 回执策略复核器（纯静态）。
 */
export class ReceiptPolicy {
  private constructor() {}

  /**
   * 在 `AuditPacks.verify` 之上追加保留期/绑定/见证人策略。
   * @param pack 审计包。
   * @param trustStore 回执签名信任根。
   * @param expected 带外承诺。
   * @param options 策略选项。
   * @returns 合并后的整包结论（策略问题压 `ok`/`compliant`）。
   */
  public static verify(
    pack: AuditPack,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    options: ReceiptPolicyOptions = {},
  ): AuditPackVerdict {
    const base = AuditPacks.verify(pack, trustStore, expected, options.anchorTrust);
    const now = (options.now ?? new Date()).getTime();
    const problems: ReceiptProblem[] = [...base.problems];
    const receipts = Array.isArray(pack.receipts) ? pack.receipts : [];
    for (const receipt of receipts) {
      const seq = typeof receipt?.payload?.seq === 'number' ? receipt.payload.seq : 0;
      const retentionUntil = receipt?.payload?.retentionUntil;
      if (options.requireRetention === true && retentionUntil === undefined) {
        problems.push({
          code: 'RETENTION_EXPIRED',
          seq,
          detail: KernelTexts.get('receiptPolicy.verify.detail.1'),
        });
      } else if (retentionUntil !== undefined) {
        const until = Date.parse(retentionUntil);
        if (Number.isNaN(until)) {
          problems.push({
            code: 'RETENTION_EXPIRED',
            seq,
            detail: KernelTexts.get('receiptPolicy.verify.detail.2', { arg0: String(retentionUntil) }),
          });
        } else if (until < now) {
          problems.push({
            code: 'RETENTION_EXPIRED',
            seq,
            detail: KernelTexts.get('receiptPolicy.verify.detail.3', { arg0: String(retentionUntil), arg1: String(new Date(now).toISOString()) }),
          });
        }
      }
      const expectedHash = options.expectedCounterpartyEnvelopeHash;
      if (expectedHash !== undefined) {
        const actual = receipt?.payload?.counterpartyBinding?.envelopeHash;
        if (actual !== expectedHash) {
          problems.push({
            code: 'COUNTERPARTY_MISMATCH',
            seq,
            detail: KernelTexts.get('receiptPolicy.verify.detail.4', { arg0: String(actual ?? KernelTexts.get('receiptPolicy.verify.text.1')), arg1: String(expectedHash) }),
          });
        }
      }
      if (options.witnessQuorum !== undefined) {
        const quorum = options.witnessQuorum;
        const anchors = Array.isArray(receipt?.anchors) ? receipt.anchors : [];
        const witnesses = new Set<string>();
        for (const anchor of anchors) {
          if (anchor?.kind !== 'rfc3161' || typeof anchor.token !== 'string') continue;
          for (const trust of quorum.trusts) {
            const verdict = Rfc3161Verifier.verify(anchor.token, payloadOf(receipt), { trust });
            if (verdict.status === 'verified' && verdict.signerFingerprint !== undefined) {
              witnesses.add(verdict.signerFingerprint);
            }
          }
        }
        if (witnesses.size < quorum.threshold) {
          problems.push({
            code: 'WITNESS_QUORUM_NOT_MET',
            seq,
            detail: KernelTexts.get('receiptPolicy.verify.detail.5', { arg0: String(witnesses.size), arg1: String(quorum.threshold) }),
          });
        }
      }
    }
    const policyCodes = new Set<ReceiptProblemCode>([
      'RETENTION_EXPIRED',
      'COUNTERPARTY_MISMATCH',
      'WITNESS_QUORUM_NOT_MET',
    ]);
    const policyFailed = problems.some((problem) => policyCodes.has(problem.code));
    return {
      ...base,
      ok: base.ok && !policyFailed,
      compliant: base.compliant && !policyFailed,
      problems,
    };
  }
}

/**
 * 取回执载荷的规范化字节（签名字节与 TSA imprint 的共同输入）。
 * @param receipt 回执（可能来自不可信 JSON）。
 * @returns UTF-8 规范字节；不可规范化时返回空 Buffer（由上游问题码承担）。
 */
const payloadOf = (receipt: ActionReceipt): Buffer => {
  try {
    return Buffer.from(Jcs.serialize(receipt.payload), 'utf8');
  } catch {
    return Buffer.alloc(0);
  }
};
