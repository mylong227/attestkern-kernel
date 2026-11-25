
/** 退火接受选项。 */
export interface AnnealedAcceptanceOptions {
  /** 种子（默认 20260913；同种子恒同序列）。 */
  readonly seed?: number;
  /** 初始温度 T0（默认 1.0；温度越高越容易接受劣解）。 */
  readonly initialTemperature?: number;
  /** 每次接受的冷却系数（0..1，1 = 恒温；默认 0.95）。 */
  readonly cooling?: number;
}
