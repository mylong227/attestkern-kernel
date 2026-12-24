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
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { SignedReceiptSummary } from '../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import { Rfc3161Verifier, type Rfc3161TrustInput } from './anchors/rfc3161Verifier.ts';
import type { TrustStore } from './auditPack/trustStore.ts';
import { AuditPacks } from './auditPack/auditPacks.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { WitnessThreshold } from './witness/witnessThreshold.ts';
import { Shape } from '../../foundation/shape/shape.ts';
export type { ReceiptPolicyOptions } from "./receiptPolicy/receiptPolicyOptions.ts";
export type { ReceiptWitnessQuorum } from "./receiptPolicy/receiptWitnessQuorum.ts";

import type { ReceiptPolicyOptions } from "./receiptPolicy/receiptPolicyOptions.ts";
import type { ReceiptWitnessQuorum } from "./receiptPolicy/receiptWitnessQuorum.ts";

/**
 * 回执策略复核器（纯静态）。
 */
export class ReceiptPolicy {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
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
    const rawOptions: unknown = options;
    const optionsValid = Shape.isObject(rawOptions);
    const policy: ReceiptPolicyOptions = optionsValid ? rawOptions as ReceiptPolicyOptions : {};
    const base = AuditPacks.verify(pack, trustStore, expected, policy.anchorTrust);
    const problems: ReceiptProblem[] = [...base.problems];
    if (!optionsValid) {
      problems.push({
        code: 'RECEIPT_POLICY_INVALID',
        seq: 0,
        detail: '策略 options 必须是对象（收到 null/数组/原始值）',
      });
    }
    const rawNow = policy.now ?? new Date();
    const now = rawNow instanceof Date ? rawNow.getTime() : Number.NaN;
    if (!Number.isFinite(now)) {
      problems.push({
        code: 'RECEIPT_POLICY_INVALID',
        seq: 0,
        detail: '策略 now 必须是合法 Date 时刻',
      });
    }
    const receipts = Shape.isObject(pack) && Array.isArray(pack.receipts) ? pack.receipts : [];
    for (const receipt of receipts) {
      const seq = typeof receipt?.payload?.seq === 'number' ? receipt.payload.seq : 0;
      const retentionUntil = receipt?.payload?.retentionUntil;
      if (policy.requireRetention === true && retentionUntil === undefined) {
        problems.push({
          code: 'RETENTION_EXPIRED',
          seq,
          detail: `策略要求声明 retentionUntil，但该回执未声明（视为保留承诺缺失）`,
        });
      } else if (retentionUntil !== undefined) {
        const until = Date.parse(retentionUntil);
        if (Number.isNaN(until)) {
          problems.push({
            code: 'RETENTION_EXPIRED',
            seq,
            detail: `retentionUntil 不是可解析时间：${String(retentionUntil)}`,
          });
        } else if (Number.isFinite(now) && until < now) {
          problems.push({
            code: 'RETENTION_EXPIRED',
            seq,
            detail: `retentionUntil=${String(retentionUntil)} 已过期（复核时刻 ${String(new Date(now).toISOString())}）`,
          });
        }
      }
      const expectedHash = policy.expectedCounterpartyEnvelopeHash;
      if (expectedHash !== undefined) {
        const actual = receipt?.payload?.counterpartyBinding?.envelopeHash;
        if (actual !== expectedHash) {
          problems.push({
            code: 'COUNTERPARTY_MISMATCH',
            seq,
            detail: `counterpartyBinding.envelopeHash=${String(actual ?? `(缺失)`)} ≠ 期望 ${String(expectedHash)}`,
          });
        }
      }
      if (policy.witnessQuorum !== undefined) {
        const witnessProblem = ReceiptPolicy.verifyWitnessQuorum(
          receipt,
          policy.witnessQuorum,
          seq,
        );
        if (witnessProblem !== undefined) problems.push(witnessProblem);
      }
    }
    const policyCodes = new Set<ReceiptProblemCode>([
      'RETENTION_EXPIRED',
      'COUNTERPARTY_MISMATCH',
      'WITNESS_QUORUM_NOT_MET',
      'WITNESS_QUORUM_UNSAFE',
      'RECEIPT_POLICY_INVALID',
    ]);
    const policyFailed = problems.some((problem) => policyCodes.has(problem.code));
    return {
      ...base,
      ok: base.ok && !policyFailed,
      // 先判策略失败：策略通过时才需要读 base.compliant（否则 || 短路让该分支不可达）。
      compliant: !policyFailed && base.compliant,
      problems,
    };
  }

  /** 校验 quorum 配置安全阈值并统计不同 TSA 签名者。 */
  private static verifyWitnessQuorum(
    receipt: ActionReceipt,
    quorum: ReceiptWitnessQuorum,
    seq: number,
  ): ReceiptProblem | undefined {
    const candidate: unknown = quorum;
    if (!Shape.isObject(candidate)) {
      return {
        code: 'WITNESS_QUORUM_UNSAFE',
        seq,
        detail: 'witnessQuorum 配置非法（必须是含 threshold/trusts 的对象）',
      };
    }
    const rawTrusts = candidate['trusts'];
    const trusts = Array.isArray(rawTrusts) ? rawTrusts : [];
    const threshold = candidate['threshold'];
    const faulty = candidate['faulty'] ?? 0;
    const thresholdValid = typeof threshold === 'number' && Number.isInteger(threshold);
    const faultyValid = typeof faulty === 'number' && Number.isInteger(faulty);
    const n = trusts.length;
    const k = thresholdValid ? threshold : Number.NaN;
    const f = faultyValid ? faulty : Number.NaN;
    if (!thresholdValid || !faultyValid || n < 1 || k < 1 || k > n || f < 0 || f >= n ||
        !WitnessThreshold.tolerates(n, k, f)) {
      return {
        code: 'WITNESS_QUORUM_UNSAFE',
        seq,
        detail:
          `quorum 配置不满足 2k-n>f：n=${String(n)} k=${String(threshold)} f=${String(faulty)}` +
          `（n>=1、1<=k<=n、0<=f<n）`,
      };
    }
    const witnesses = new Set<string>();
    const payload = ReceiptPolicy.payloadOf(receipt);
    const anchors = Array.isArray(receipt?.anchors) ? receipt.anchors : [];
    for (const anchor of anchors) {
      if (anchor?.kind !== 'rfc3161' || typeof anchor.token !== 'string') continue;
      for (const trust of trusts) {
        try {
          const verdict = Rfc3161Verifier.verify(anchor.token, payload, { trust: trust as Rfc3161TrustInput });
          if (verdict.status === 'verified' && verdict.signerFingerprint !== undefined) {
            witnesses.add(verdict.signerFingerprint);
          }
        } catch {
          // 单个信任输入/令牌异常不推翻其他见证者，但绝不贡献有效见证。
        }
      }
    }
    if (witnesses.size >= k) return undefined;
    return {
      code: 'WITNESS_QUORUM_NOT_MET',
      seq,
      detail:
        `见证人 ${String(witnesses.size)} < quorum ${String(k)}` +
        `（不同 TSA 签名者去重；n=${String(n)} f=${String(f)}，2k-n>f 已满足）`,
    };
  }

  /**
   * 取回执载荷的规范化字节（签名字节与 TSA imprint 的共同输入）。
   * @param receipt 回执（可能来自不可信 JSON）。
   * @returns UTF-8 规范字节；不可规范化时返回空 Buffer（由上游问题码承担）。
   */
  private static payloadOf(receipt: ActionReceipt): Buffer {
    try {
      return Buffer.from(Jcs.serialize(receipt.payload), 'utf8');
    } catch {
      return Buffer.alloc(0);
    }
  }
}
