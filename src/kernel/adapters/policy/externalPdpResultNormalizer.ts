import type { ExternalPdpResult } from '../../../contracts/ports/security/authzen/externalPdpResult.ts';
import type { PolicyMappingAudit } from '../../../contracts/ports/security/authzen/policyMappingAudit.ts';

/**
 * 外部 PDP 裁决归一器（P1-E OPA/Cedar 适配器 spike 的内核侧形态）。
 *
 * 内核不内置 OPA/Cedar 引擎（方案 §6），只定义把引擎原始裁决归一到 AuthZEN 的
 * 唯一口径，供宿主适配器复用。核心 fail-closed 纪律：
 * - OPA：undefined / 未定义（!defined）→ deny + not-applicable，绝不默认放行；
 * - Cedar：effect=allow 但 hadError（skip-on-error 陷阱）→ deny + error，不把异常当允许。
 * 任何形状非法的输入一律 deny + error，不抛裸异常。
 */
export class ExternalPdpResultNormalizer {
  private constructor() {}

  /** 归一一份外部 PDP 裁决；永不返回 permit 除非引擎明确给出 allow 且无错。 */
  public static normalize(result: unknown): PolicyMappingAudit {
    if (typeof result !== 'object' || result === null) {
      return ExternalPdpResultNormalizer.audit('unknown', 'deny', 'error', true, ['INVALID_PDP_RESULT']);
    }
    const value = result as ExternalPdpResult;
    if (value.engine === 'opa') return ExternalPdpResultNormalizer.opa(value);
    if (value.engine === 'cedar') return ExternalPdpResultNormalizer.cedar(value);
    return ExternalPdpResultNormalizer.audit('unknown', 'deny', 'error', true, ['UNKNOWN_ENGINE']);
  }

  private static opa(value: Extract<ExternalPdpResult, { engine: 'opa' }>): PolicyMappingAudit {
    if ('hadError' in value) {
      return ExternalPdpResultNormalizer.audit('opa', 'deny', 'error', true, ['INVALID_OPA_SHAPE']);
    }
    if (value.defined !== true || value.allow === undefined) {
      return ExternalPdpResultNormalizer.audit('opa', 'deny', 'not-applicable', false, ['OPA_UNDEFINED']);
    }
    return value.allow === true
      ? ExternalPdpResultNormalizer.audit('opa', 'permit', 'matched', false, ['OPA_ALLOW'])
      : ExternalPdpResultNormalizer.audit('opa', 'deny', 'matched', false, ['OPA_DENY']);
  }

  private static cedar(value: Extract<ExternalPdpResult, { engine: 'cedar' }>): PolicyMappingAudit {
    if (value.hadError === true || value.effect === undefined) {
      return ExternalPdpResultNormalizer.audit('cedar', 'deny', 'error', true, ['CEDAR_SKIP_ON_ERROR']);
    }
    return value.effect === 'allow'
      ? ExternalPdpResultNormalizer.audit('cedar', 'permit', 'matched', false, ['CEDAR_ALLOW'])
      : ExternalPdpResultNormalizer.audit('cedar', 'deny', 'matched', false, ['CEDAR_DENY']);
  }

  private static audit(
    engine: string,
    decision: PolicyMappingAudit['decision'],
    status: PolicyMappingAudit['status'],
    skipOnErrorRisk: boolean,
    reasons: readonly string[],
  ): PolicyMappingAudit {
    return { engine, decision, status, skipOnErrorRisk, reasons };
  }
}
