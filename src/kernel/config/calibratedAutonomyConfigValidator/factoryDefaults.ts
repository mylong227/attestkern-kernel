
/** 出厂缺省（defaults/kernel/calibratedAutonomy.json 的形状）。 */
export interface FactoryDefaults {
  readonly alpha: Readonly<Record<string, number>>;
  readonly minCalibration: number;
}
