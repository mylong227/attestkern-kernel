
/** 轨迹规则四件套（M101；全部可选——缺省档见各字段注释）。 */
export interface TrajectoryRulesOptions {
  /** 步数上界（工具调用次数）；缺省 undefined = 不检查。 */
  readonly maxSteps?: number | undefined;
  /** 工具白名单（调用名单独检查）；缺省 undefined = 不检查。 */
  readonly toolWhitelist?: readonly string[] | undefined;
  /**
   * 调用指纹循环阈值：同 name + 同参数摘要的调用**重复次数**超过该值即命中
   * （LangSmith/Arize 共识：指纹循环检测优于单纯步数上限）。未传 = 不检查
   * （absent ≠ 启用——脚本层缺省 3）。
   */
  readonly loopRepeatThreshold?: number | undefined;
  /** 错误率上界（失败 tool_result 占比，0–1）；缺省 undefined = 不检查。 */
  readonly maxErrorRate?: number | undefined;
}
