import type { EvolutionSignal } from "./evolutionSignal.ts";

/**
 * 进化信号源端口（GEE Kernel ① ingest 环）：从生产运行数据采集进化信号。
 *
 * 实现须**确定性**（同输入恒同信号序列）且**有界**（单次采集量有上限，绝不无界膨胀）；
 * 消费语义由实现自持（游标 / 去重），重复 `collect()` 不得重复出信号。
 */
export interface EvolutionSignalSourcePort {
  /** 采集自上次以来的新信号（按数据到达序；空数组 = 无新信号）。 */
  collect(): readonly EvolutionSignal[];
}
