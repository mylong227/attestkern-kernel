/** 外部 PDP 裁决归一的可审计记录：引擎、原始裁决、归一结果、跳错陷阱标记。 */
export interface PolicyMappingAudit {
  /** 引擎类型。 */
  readonly engine: string;
  /** 归一后的 AuthZEN 决定。 */
  readonly decision: 'permit' | 'deny' | 'ask';
  /** 归一后的求值状态。 */
  readonly status: 'matched' | 'not-applicable' | 'error';
  /** 是否命中引擎错误/属性缺失（Cedar skip-on-error 风险）。 */
  readonly skipOnErrorRisk: boolean;
  /** 机读理由码。 */
  readonly reasons: readonly string[];
}
