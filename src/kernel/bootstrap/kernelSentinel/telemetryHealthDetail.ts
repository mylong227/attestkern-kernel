import type { TelemetryChainState } from '../../../contracts/ports/runtime/runtimeTelemetry/telemetryChainReport.ts';

/** 六分区之一：遥测链。 */
export interface TelemetryHealthDetail extends Record<string, unknown> {
  /**
   * 链校验机读三态（R4/p01-3）：`verified` / `broken` / `unverifiable`。
   *
   * 面板按三态渲染：`unverifiable` **不是**健康（旧格式或被整体剥除链字段），
   * 与 `broken` 一样必须降级呈现，只是问题码不同。
   */
  readonly chainState: TelemetryChainState;
  /** 链完整性布尔结论（仅 `verified` 为 true；`unverifiable` 不是健康）。 */
  readonly chainOk: boolean;
  /** 旧格式/链字段被整体剥除（`unverifiable` 成因）。 */
  readonly legacy: boolean;
  /** 部分记录缺链字段（`broken` 成因）。 */
  readonly chainFieldsMissing: boolean;
  readonly count: number;
}
