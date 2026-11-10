/**
 * 校准自主性配置段（M45）——`omniharness.json` / `OmniHarnessConfig.calibratedAutonomy`。
 *
 * 缺省 `enabled:false`（放权是风险面，显式开启）；开启后审批端口包一层
 * 共形风险控制装饰器（`kernel/core/loop/stepCalibratedApproval`），对校准充分且
 * 风险分低于阈值的审批升级直接放行——分布无关保证见 `ConformalRiskCalibrator` 头注。
 */
export interface CalibratedAutonomyConfig {
  /** 是否启用（缺省 false）。 */
  readonly enabled?: boolean | undefined;
  /** 各效果类的风险预算 α（0,1 开区间；越小越保守）。 */
  readonly alpha?: {
    /** 只读类（缺省 0.05）。 */
    readonly readOnly?: number | undefined;
    /** 状态变更类（缺省 0.02）。 */
    readonly stateMutating?: number | undefined;
    /** 提权执行类（缺省 0.01）。 */
    readonly privilegedActuate?: number | undefined;
  };
  /** 每类最少校准单元数（不足不放权；缺省 30）。 */
  readonly minCalibration?: number | undefined;
}
