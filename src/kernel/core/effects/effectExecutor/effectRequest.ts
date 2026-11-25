import type { EffectKind } from "./effectKind.ts";

/** 一次裁决请求。 */
export interface EffectRequest {
  /** 副作用类别。 */
  readonly kind: EffectKind;
  /** 命令文本或绝对路径。 */
  readonly target: string;
  /** 人类可读目的（审计字段；不参与裁决）。 */
  readonly purpose: string;
  /** 会话 id（可选；审计关联用）。 */
  readonly sessionId?: string | undefined;
}
