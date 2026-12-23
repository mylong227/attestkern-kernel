import type { CorePorts } from "../../../contracts/ports/config/corePorts.ts";
import type { CalibratedAutonomyPort } from '../../../contracts/ports/security/calibrationFeed/calibratedAutonomyPort.ts';

/** 基础设施端口的装配结果：切片 + 燧专用内部件。 */
export interface CorePortsAssembly {
  /** 并入 `ResolvedConfig` 的端口切片。 */
  readonly ports: CorePorts;
  /** 校准放行端口（M45 观测 + M47 证据；`calibratedAutonomy.enabled` 时装配；缺省 off）。 */
  readonly calibratedApproval: CalibratedAutonomyPort | undefined;
}
