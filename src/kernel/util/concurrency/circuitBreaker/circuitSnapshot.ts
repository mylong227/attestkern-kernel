import type { CircuitState } from "./circuitState.ts";

/**
 * 熔断状态快照（只读，供上报与断言）。
 */
export interface CircuitSnapshot {
  /** 当前状态（快照前已按冷却窗口惰性推进）。 */
  readonly state: CircuitState;
  /** closed 状态下的连续失败计数。 */
  readonly failures: number;
  /** 开路起点毫秒时间戳；非 open 状态为 undefined。 */
  readonly openedAt: number | undefined;
  /** 半开状态已放行但未返回的探测数。 */
  readonly halfOpenInFlight: number;
  /** 半开状态已成功的探测数（达 halfOpenMaxProbes 即复位）。 */
  readonly halfOpenSuccesses: number;
}
