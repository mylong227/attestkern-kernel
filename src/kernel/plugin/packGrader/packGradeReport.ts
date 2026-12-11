import type { PackCapability, PackFinding } from "../packStaticScanner.ts";
import type { PackGradeCode } from "./packGradeCode.ts";
import type { PackRating } from "./packRating.ts";
import type { SandboxLegVerdict } from "./sandboxLegVerdict.ts";

/** 分级结论（**这就是门禁输出**：市场页/CLI/安装器都读它）。 */
export interface PackGradeReport {
  /** 评级。 */
  readonly rating: PackRating;
  /** 是否允许安装（C ⇒ false）。 */
  readonly installable: boolean;
  /** 三条腿的证据（逐条可复核）。 */
  readonly evidence: {
    readonly scan: {
      readonly scannedFiles: number;
      readonly findings: readonly PackFinding[];
      readonly capabilities: readonly PackCapability[];
    };
    readonly sandbox: SandboxLegVerdict;
    readonly diff: {
      /** 声明了但没扫到（保守，不降级）。 */
      readonly declaredUnused: readonly PackCapability[];
      /** 扫到但没声明（**风险**，一票 C）。 */
      readonly undeclared: readonly PackCapability[];
    };
  };
  /** 降级/否决原因（每档都给得出，供市场页直接展示）。 */
  readonly reasons: readonly string[];
  /** **可机读**评级依据码（与 `reasons` 一一对应，供门禁/告警分流）。 */
  readonly codes: readonly PackGradeCode[];
}
