import { Jcs } from '../receipts/jcs.ts';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity.ts';
import type {
  TaintAttestation,
  TaintProblem,
  TaintSignature,
  TaintVerdict,
  ToolEffectClass,
} from '../../contracts/ports/security/contextTaint.ts';
import type { ContextTaint } from './contextTaint.ts';

/** 构建 CTA 信封的输入。 */
export interface BuildTaintAttestationInput {
  readonly taint: ContextTaint;
  readonly invocationId: string;
  readonly parentTraceRef: string;
  readonly toolEffectClass: ToolEffectClass;
  readonly stepUpReceiptHash?: string | undefined;
  /** 签发时钟（测试注入）。 */
  readonly now?: Date | undefined;
  /** TTL 秒（缺省 60，与草案示例/时钟容差一致）。 */
  readonly ttlSeconds?: number | undefined;
  /** 签名身份（可选；缺省未签名，复核如实标 missing signature 不伪造）。 */
  readonly signer?: AgentIdentityPort | undefined;
}

/**
 * CTA 信封构建/复核（纯逻辑，无 IO）。
 *
 * 签名覆盖 `JCS(attestation without signature)`；`kid = signer.runtimeId()`。
 * 未注入 signer 时 `signature` 省略——调用方必须知道「未签名」不等于「已验签」。
 */
export class TaintAttestationBuilder {
  private constructor() {}

  /**
   * 构造一条 CTA 信封。
   * @param input 污点状态、调用 id、trace 锚、效果类、可选 step-up 哈希。
   * @returns CTA 信封（可能未签名）。
   */
  public static build(input: BuildTaintAttestationInput): TaintAttestation {
    const now = input.now ?? new Date();
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + (input.ttlSeconds ?? 60);
    const unsigned: Omit<TaintAttestation, 'signature'> = {
      ctaVersion: '1.0',
      invocationId: input.invocationId,
      parentTraceRef: input.parentTraceRef,
      systemPromptDigest: input.taint.systemPromptDigest(),
      dataPlaneMerkleRoot: input.taint.merkleRoot(),
      taintLatticeLevel: input.taint.level,
      toolEffectClass: input.toolEffectClass,
      ...(input.stepUpReceiptHash !== undefined
        ? { stepUpReceiptHash: input.stepUpReceiptHash }
        : {}),
      iat,
      exp,
    };
    if (input.signer === undefined) return unsigned;
    const signature: TaintSignature = {
      alg: 'Ed25519',
      kid: input.signer.runtimeId(),
      sig: input.signer.sign(Jcs.serialize(unsigned)),
    };
    return { ...unsigned, signature };
  }

  /**
   * 复核 CTA 信封（字段 / 时间窗 / 可选签名）。
   * @param attestation CTA 信封。
   * @param options `now` 与验签身份（提供时校验签名）。
   * @returns 结论与问题码。
   */
  public static verify(
    attestation: TaintAttestation,
    options: { readonly now?: Date | undefined; readonly signer?: AgentIdentityPort | undefined } = {},
  ): TaintVerdict {
    const problems: TaintProblem[] = [];
    if (attestation.ctaVersion !== '1.0') {
      problems.push({ code: 'MISSING_FIELD', detail: 'ctaVersion must be 1.0' });
    }
    for (const [field, value] of [
      ['invocationId', attestation.invocationId],
      ['parentTraceRef', attestation.parentTraceRef],
      ['systemPromptDigest', attestation.systemPromptDigest],
      ['dataPlaneMerkleRoot', attestation.dataPlaneMerkleRoot],
    ] as const) {
      if (typeof value !== 'string' || value.length === 0) {
        problems.push({ code: 'MISSING_FIELD', detail: `${field} is required` });
      }
    }
    const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
    if (!Number.isFinite(attestation.iat) || !Number.isFinite(attestation.exp)) {
      problems.push({ code: 'MISSING_FIELD', detail: 'iat/exp must be finite numbers' });
    } else if (attestation.exp <= nowSeconds) {
      problems.push({ code: 'EXPIRED', detail: `expired at ${String(attestation.exp)}` });
    } else if (attestation.iat > nowSeconds + 60) {
      problems.push({ code: 'NOT_YET_VALID', detail: `iat ${String(attestation.iat)} is in the future` });
    }
    if (attestation.signature !== undefined && options.signer !== undefined) {
      const { signature: _signature, ...unsigned } = attestation;
      const valid = options.signer.verify(
        Jcs.serialize(unsigned),
        attestation.signature.sig,
      );
      if (!valid) {
        problems.push({ code: 'SIGNATURE_INVALID', detail: 'CTA signature does not verify' });
      }
      if (attestation.signature.kid !== options.signer.runtimeId()) {
        problems.push({
          code: 'SIGNATURE_INVALID',
          detail: `signer kid ${attestation.signature.kid} != ${options.signer.runtimeId()}`,
        });
      }
    }
    // 2026-11-12 审计 P1（M52）：带签名但**没给验证器** ≠ 未签名——全仓其它验证器的
    // 诚实口径是「没查必须说没查」（UNPROVEN_ORIGIN / signatureChecked:false）。旧实现
    // 此处静默返回 ok:true + 零问题码：攻击者完全可控的 CTA 信封（污点等级/摘要）会被
    // 消费者当成已证实。签名未被检查必须如实报告（fail-closed）。
    if (attestation.signature !== undefined && options.signer === undefined) {
      problems.push({
        code: 'SIGNATURE_UNCHECKED',
        detail: 'attestation is signed but no verifier was provided; origin unproven',
      });
    }
    return { ok: problems.length === 0, problems };
  }
}
