import type { ContentTrustTier } from '../security/trustTier.ts';

/** 检索期投毒闸门策略：全部 fail-closed，只有「是否拒绝 untrusted」与来源档可调。 */
export interface RetrievalGatePolicy {
  /** 注入扫描所用的来源信任档，缺省 'memory'（最严，阈值=1）。 */
  readonly tier?: ContentTrustTier | undefined;
  /** 是否拒绝 `trust=untrusted` 的候选；缺省 true。 */
  readonly rejectUntrusted?: boolean | undefined;
  /** 注入扫描阈值覆盖（传给 PromptInjectionGuard）；缺省用档位默认。 */
  readonly thresholds?: Readonly<Partial<Record<ContentTrustTier, number>>> | undefined;
  /** 裁决参考时刻（ISO）；缺省用构造时注入的 now。 */
  readonly now?: string | undefined;
}
