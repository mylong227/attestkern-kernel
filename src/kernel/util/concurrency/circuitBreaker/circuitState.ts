
/**
 * 熔断器状态：`closed` 正常放行 / `open` 开路快速失败 / `half-open` 半开探测。
 */
export type CircuitState = 'closed' | 'open' | 'half-open';
