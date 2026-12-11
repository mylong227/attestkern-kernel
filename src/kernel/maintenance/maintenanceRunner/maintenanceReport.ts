import { type ServeInstanceRecord } from "../serveInstance.ts";
import { type SessionGcReport } from "../sessionGc.ts";
import { type TmpSweepReport } from "../tmpSweep.ts";

/** 巡检报告（各子步骤的账目汇总）。 */
export interface MaintenanceReport {
  /** 是否实际执行（`ATTESTKERN_MAINTENANCE=off` 时为 false，其余字段为空账）。 */
  readonly enabled: boolean;
  /** 本轮是否 dry-run（各子步骤只报告不删除）。 */
  readonly dryRun: boolean;
  /** 停用原因（enabled 时为 undefined）。 */
  readonly reason?: string | undefined;
  /** 每个临时根一份清扫报告。 */
  readonly tmp: readonly TmpSweepReport[];
  /** 被清扫的陈旧 serve 实例记录。 */
  readonly pidSwept: readonly ServeInstanceRecord[];
  /** 会话 GC 报告（从未运行——例如目录不存在——时为 null）。 */
  readonly sessions: SessionGcReport | null;
  /** 会话目录半截临时文件清理数。 */
  readonly sessionTempFiles: number;
}
