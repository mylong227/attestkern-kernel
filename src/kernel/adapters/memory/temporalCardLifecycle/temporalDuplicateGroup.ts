import type { TemporalFactCard } from "../temporalFactCard.ts";

/**
 * 同 `s+p+o` 的重复卡组（至少两条；组内顺序即 ingest 序）。
 *
 * 用非空元组表达「重复组」不变量，调用方无需再对 `group[0]` 做空值兜底。
 */
export type TemporalDuplicateGroup = readonly [
  TemporalFactCard,
  TemporalFactCard,
  ...TemporalFactCard[],
];
