import type { SandboxDenialCategory } from '../../../../contracts/ports/runtime/sandbox/sandboxDenialCategory.ts';
import type { EffectRequest } from "./effectRequest.ts";

/** 副作用被拒绝（fail-closed；调用方按业务语义转成结果或错误）。 */
export class EffectDeniedError extends Error {
  /** 机读错误码。 */
  public readonly code = 'EFFECT_DENIED';
  /** 拒绝分类。 */
  public readonly category: SandboxDenialCategory | undefined;
  /** 拒绝原因。 */
  public readonly reason: string;

  /**
   * @param request 被拒绝的副作用请求。
   * @param reason 人类可读原因。
   * @param category 拒绝分类。
   */
  public constructor(
    public readonly request: EffectRequest,
    reason: string,
    category: SandboxDenialCategory | undefined,
  ) {
    super(`副作用被沙箱拒绝：${request.purpose} -> ${request.target}（${reason}）`);
    this.name = 'EffectDeniedError';
    this.reason = reason;
    this.category = category;
  }
}
