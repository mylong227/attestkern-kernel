
/** 解析结论（组装直用形状）。 */
export interface ResolvedCalibratedAutonomy {
  readonly enabled: boolean;
  readonly alpha: Readonly<Record<'READ_ONLY' | 'STATE_MUTATING' | 'PRIVILEGED_ACTUATE', number>>;
  readonly minCalibration: number;
}
