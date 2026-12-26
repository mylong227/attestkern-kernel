
/** 执行后写的结果。 */
export interface EffectResult {
  readonly effectId: string;
  readonly ok: boolean;
  readonly at: string;
  /** 失败摘要（成功时省略）。 */
  readonly detail?: string | undefined;
}
