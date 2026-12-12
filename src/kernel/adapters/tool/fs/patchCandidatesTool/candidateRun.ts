/** 单候选的真实测试结果。 */
export interface CandidateRun {
  /** 候选序号。 */
  readonly index: number;
  /** 测试是否通过。 */
  readonly passed: boolean;
  /** 退出码（超时/信号终止时为 null）。 */
  readonly exitCode: number | null;
  /** 是否超时。 */
  readonly timedOut: boolean;
  /** 人类可读摘要。 */
  readonly note: string;
  /** 验证期间目标被改动时，恢复前留档的路径（相对工作区根）；没有改动则缺省。 */
  readonly archived?: readonly string[] | undefined;
  /**
   * 恢复失败的目标（2026-12-12 CR4，R4/p18-4）：这些目标**仍是候选的补丁后内容**。
   *
   * 真实来源不是崩溃（那是 R3-U4 的恢复日志）：磁盘满、AV/索引器占用把 rename 的退避耗尽、
   * 租约被判接管都会走到这里。旧实现只写日志、对外仍宣称「工作区已恢复原状」——与事实相反。
   */
  readonly restoreFailures?: readonly string[] | undefined;
  /** 本次试跑的崩溃恢复日志路径（恢复失败时原内容仍在其中，下次调用会自动消费）。 */
  readonly journal?: string | undefined;
}
