
/**
 * 装配后**必然存在**的可选配置字段：组合根填完默认端口后，这些字段不再是可选。
 *
 * 为什么用映射类型而不是在 `ResolvedConfig` 里逐字段重声明：重声明会让同一字段出现在
 * 两份契约里（配置面宽度指标因此重复计数，且两处类型容易漂移）。这里只声明
 * 「哪些键被收紧」这一个事实，字段类型仍只有 `OmniHarnessConfig` 一份来源。
 */
export type RequiredConfigKeys =
  | 'approvals'
  | 'sandbox'
  | 'events'
  | 'tools'
  | 'spill'
  | 'planMode'
  | 'userResponder'
  | 'todo'
  | 'plan'
  | 'retrieval'
  | 'escalation'
  | 'elevatedSandbox'
  | 'longTermMemory'
  | 'goalMaxIterations';
