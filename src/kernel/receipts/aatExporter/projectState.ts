
/** 投影期状态：只在一次 build 内有效。 */
export interface ProjectState {
  readonly toolNames: Map<string, string>;
  /** 是否把校准快照的完整单元写进 AAT（M47；缺省 true）。 */
  readonly includeCalibrationUnits: boolean;
}
