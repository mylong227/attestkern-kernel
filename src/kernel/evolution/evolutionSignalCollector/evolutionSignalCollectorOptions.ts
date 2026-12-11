import type { RuntimeTelemetryPort } from '../../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';

/** 信号采集器选项。 */
export interface EvolutionSignalCollectorOptions {
  /** 遥测端口（信号数据源；缺省 = 恒空信号流，掐断信号源的安全旁路）。 */
  readonly telemetry?: RuntimeTelemetryPort | undefined;
  /** 单次 `collect()` 最多消费的新观测行数（默认 256，有界缓冲）。 */
  readonly maxBatch?: number | undefined;
  /** success 信号要求的组合最小成员数（默认 2，与固化器口径一致）。 */
  readonly minCombinationSize?: number | undefined;
}
