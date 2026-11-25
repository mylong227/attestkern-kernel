
/** 单条检查结论（agentevals 同构 schema：{key, score, comment}）。 */
export interface TrajectoryFinding {
  /** 检查项标识（steps / tool-whitelist / loop-fingerprint / error-rate）。 */
  readonly key: string;
  /** 1 = 通过；0 = 违规。 */
  readonly score: number;
  /** 人读说明（含实测数字）。 */
  readonly comment: string;
}
