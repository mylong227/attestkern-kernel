import type { AuthZenDecision } from '../../../contracts/ports/security/authzen/authZenDecision.ts';
import type { AuthZenDecisionPort } from '../../../contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../../contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenFloorOptions } from '../../../contracts/ports/security/authzen/authZenFloorOptions.ts';
import type { AuthZenFloorMode } from '../../../contracts/ports/security/authzen/authZenFloorMode.ts';
import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';
import type { AuthZenVerdict } from '../../../contracts/ports/security/authzen/authZenVerdict.ts';

import { AuthZenRequestGuard } from './authZenRequestGuard.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';

/**
 * AuthZEN 策略 floor 组合器：内置不可覆盖策略 + 可选外部 PDP。
 *
 * 三条铁律（对应 P1-E 验收判据）：
 * 1. floor 的 deny/ask **不可被外部 PDP 放宽**——外部 permit 只能作用于 floor permit 的请求；
 * 2. 外部 PDP 评估出错一律 fail-closed（deny 或 ask），绝不因异常静默放行，且不把异常当未匹配；
 * 3. `evaluate-only` 影子模式只记录分歧，不改变生效决定——用于上线前对照内置/外部策略差异。
 *
 * 不内置 Cedar/OPA 引擎：外部决策由宿主注入的 {@link AuthZenDecisionPort} 提供。
 */
export class AuthZenFloorPolicy {
  private static readonly OPTIONS_SHAPE = Shape.objectOf({
    mode: Shape.optional(Shape.literal('enforce', 'evaluate-only')),
    onExternalError: Shape.optional(Shape.literal('deny', 'ask')),
    name: Shape.optional(Shape.matching(/\S/u)),
    expectedPolicyHash: Shape.optional(Shape.matching(/^[a-f0-9]{64}$/u)),
  });

  /** 内置 floor 策略端口（不可覆盖，代码固定）。 */
  private readonly floor: AuthZenDecisionPort;
  /** 外部 PDP（宿主注入；未配置时只按 floor 裁决）。 */
  private readonly external: AuthZenDecisionPort | undefined;
  /** 执行模式。 */
  private readonly mode: AuthZenFloorMode;
  /** 外部评估出错时的回退决定（永不 permit）。 */
  private readonly onExternalError: 'deny' | 'ask';
  /** 组合器标识（写入审计理由）。 */
  private readonly name: string;
  /** 外部 PDP 策略包摘要钉住；有外部 PDP 时缺失即配置非法。 */
  private readonly expectedPolicyHash: string | undefined;
  /** 选项形状/外部摘要钉住是否合法。 */
  private readonly optionsValid: boolean;

  /**
   * @param floor 内置 floor 策略端口（必须不可被外部覆盖）。
   * @param external 外部 AuthZEN PDP；未配置时只按 floor 裁决。
   * @param options 组合器选项（模式、出错回退、名称）。
   */
  public constructor(
    floor: AuthZenDecisionPort,
    external?: AuthZenDecisionPort | undefined,
    options: AuthZenFloorOptions = {},
  ) {
    const rawOptions: unknown = options;
    const source: Readonly<Partial<AuthZenFloorOptions>> = Shape.isObject(rawOptions) ? rawOptions : {};
    const providerRequired = external !== undefined;
    this.optionsValid = Shape.isObject(rawOptions) && AuthZenFloorPolicy.OPTIONS_SHAPE(rawOptions) &&
      (!providerRequired || rawOptions['expectedPolicyHash'] !== undefined);
    this.floor = floor;
    this.external = external;
    this.mode = source.mode ?? 'enforce';
    this.onExternalError = source.onExternalError ?? 'deny';
    this.name = source.name ?? 'authzen-floor';
    this.expectedPolicyHash = typeof source.expectedPolicyHash === 'string' ? source.expectedPolicyHash : undefined;
  }

  /** 对 AuthZEN 四元组给出最终裁决；任何异常/非法响应都收敛为 fail-closed verdict。 */
  public async decide(request: AuthZenRequest): Promise<AuthZenVerdict> {
    if (!this.optionsValid) {
      return AuthZenFloorPolicy.failedVerdict(
        AuthZenFloorPolicy.floorResponseForFailure('AuthZEN 组合器选项非法或外部策略包摘要缺失'),
        this.mode,
      );
    }
    const problems = AuthZenRequestGuard.inspect(request);
    if (problems.length > 0) {
      return AuthZenFloorPolicy.failedVerdict(
        AuthZenFloorPolicy.floorResponseForFailure(`请求形状非法：${problems.join('；')}`),
        this.mode,
      );
    }
    const floor = await AuthZenFloorPolicy.safeEvaluate(this.floor, request, 'floor', 'deny');
    const external =
      this.external === undefined
        ? undefined
        : await AuthZenFloorPolicy.safeEvaluate(
            this.external,
            request,
            'external',
            this.onExternalError,
            this.expectedPolicyHash,
          );
    return AuthZenFloorPolicy.combine(floor, external, this.mode, this.name);
  }

  /** 组合 floor 与外部响应为最终裁决（纯函数式静态方法，便于逐分支测试）。 */
  private static combine(
    floor: AuthZenDecisionResponse,
    external: AuthZenDecisionResponse | undefined,
    mode: AuthZenFloorMode,
    name: string,
  ): AuthZenVerdict {
    const reasons: string[] = [];
    if (mode === 'evaluate-only') {
      const shadow = external === undefined || external.status === 'error' ? undefined : external.decision;
      const divergence = shadow !== undefined && shadow !== floor.decision;
      reasons.push(`${name}: evaluate-only 影子模式，外部决定不生效`);
      return {
        effective: floor.decision,
        externalWouldBe: shadow,
        divergence,
        floor,
        external,
        mode,
        reasons,
      };
    }
    if (floor.decision === 'deny') {
      reasons.push(`${name}: floor 已拒绝，外部不得放宽`);
      return {
        effective: 'deny',
        externalWouldBe: external?.decision,
        divergence: external !== undefined && external.decision !== 'deny',
        floor,
        external,
        mode,
        reasons,
      };
    }
    if (floor.decision === 'ask') {
      const effective: AuthZenDecision = external?.decision === 'deny' ? 'deny' : 'ask';
      reasons.push(`${name}: floor 要求审批，外部仅可收紧为拒绝`);
      return {
        effective,
        externalWouldBe: external?.decision,
        divergence: external !== undefined && external.decision !== effective,
        floor,
        external,
        mode,
        reasons,
      };
    }
    if (external === undefined || external.status === 'not-applicable') {
      reasons.push(`${name}: floor 放行且外部无适用策略`);
      return {
        effective: 'permit',
        externalWouldBe: undefined,
        divergence: false,
        floor,
        external,
        mode,
        reasons,
      };
    }
    if (external.status === 'error') {
      reasons.push(`${name}: 外部 PDP 评估出错已 fail-closed`);
      return {
        effective: external.decision,
        externalWouldBe: undefined,
        divergence: false,
        floor,
        external,
        mode,
        reasons,
      };
    }
    return {
      effective: external.decision,
      externalWouldBe: external.decision,
      divergence: false,
      floor,
      external,
      mode,
      reasons: [...reasons, `${name}: floor 放行，采用外部决定`],
    };
  }

  /** 安全调用 PDP：异常、非法响应、status 与 decision 矛盾一律归一为 error 响应。 */
  private static async safeEvaluate(
    port: AuthZenDecisionPort,
    request: AuthZenRequest,
    source: 'floor' | 'external',
    fallback: 'deny' | 'ask',
    expectedPolicyHash?: string,
  ): Promise<AuthZenDecisionResponse> {
    try {
      const response = await port.evaluate(request);
      if (AuthZenFloorPolicy.validResponse(response, expectedPolicyHash)) {
        return response;
      }
      return AuthZenFloorPolicy.errorResponse(`${source} PDP 响应形状非法，已 fail-closed`, fallback);
    } catch (error) {
      return AuthZenFloorPolicy.errorResponse(
        `${source} PDP 评估异常：${String((error as Error).message)}`,
        fallback,
      );
    }
  }

  /** 响应形状守卫：版本/摘要必填，错误态不得 permit。 */
  private static validResponse(response: AuthZenDecisionResponse, expectedPolicyHash?: string): boolean {
    if (response === null || typeof response !== 'object') return false;
    if (response.decision !== 'permit' && response.decision !== 'deny' && response.decision !== 'ask') return false;
    if (response.status !== 'matched' && response.status !== 'not-applicable' && response.status !== 'error') return false;
    if (typeof response.policyVersion !== 'string' || response.policyVersion.trim() === '') return false;
    if (typeof response.policyHash !== 'string' || !/^[a-f0-9]{64}$/u.test(response.policyHash)) return false;
    if (!Array.isArray(response.reasons)) return false;
    if (response.status === 'error' && response.decision === 'permit') return false;
    if (response.status === 'not-applicable' && response.decision === 'ask') return false;
    if (expectedPolicyHash !== undefined && response.policyHash !== expectedPolicyHash) return false;
    return true;
  }

  /** 构造错误态响应（policyHash 用零摘要表示无策略包）。 */
  private static errorResponse(reason: string, fallback: 'deny' | 'ask'): AuthZenDecisionResponse {
    return {
      decision: fallback,
      status: 'error',
      reasons: [reason],
      policyVersion: 'unavailable',
      policyHash: '0'.repeat(64),
    };
  }

  /** 请求形状非法时的 floor 响应（固定 deny，不经任何 PDP）。 */
  private static floorResponseForFailure(reason: string): AuthZenDecisionResponse {
    return AuthZenFloorPolicy.errorResponse(reason, 'deny');
  }

  /** 请求守卫失败时构造完整 verdict（不调用外部 PDP）。 */
  private static failedVerdict(floor: AuthZenDecisionResponse, mode: AuthZenFloorMode): AuthZenVerdict {
    return {
      effective: 'deny',
      externalWouldBe: undefined,
      divergence: false,
      floor,
      external: undefined,
      mode,
      reasons: ['请求形状非法，未调用任何 PDP'],
    };
  }
}
