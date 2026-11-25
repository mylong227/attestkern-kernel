import type { AatReliabilitySummary } from "./aatReliabilitySummary.ts";
import type { AatTrustLevel } from "./aatTrustLevel.ts";

/** 构建选项。 */
export interface BuildAatOptions {
  /** Agent 身份 URI（缺省 `urn:agent:omniharness`）。 */
  readonly agentId?: string | undefined;
  /** Agent 版本（缺省内核 API_VERSION）。 */
  readonly agentVersion?: string | undefined;
  /** 授权主体（可选；写入每条记录）。 */
  readonly principal?: string | undefined;
  /** 信任等级（缺省 L0：不伪造已认证）。 */
  readonly trustLevel?: AatTrustLevel | undefined;
  /** 记录 ID 工厂（测试注入确定性 ID；缺省 randomUUID）。 */
  readonly idFactory?: (() => string) | undefined;
  /** 关闭记录的时钟（测试注入）。 */
  readonly now?: Date | undefined;
  /** 可靠性报告摘要（可选；追加入 AAT lifecycle 记录）。 */
  readonly reliability?: AatReliabilitySummary | undefined;
  /**
   * 是否把 `calibration_units` sidecar 写进 AAT（M47，缺省 true）。
   *
   * true ⇒ 导出包自足，`ConformalAatVerifier` 可按 full/delta 还原三类单元并重算；
   * false ⇒ 只写快照元数据，复核器报 `CONFORMAL_UNITS_MISSING`（不静默通过）。
   */
  readonly includeCalibrationUnits?: boolean | undefined;
}
