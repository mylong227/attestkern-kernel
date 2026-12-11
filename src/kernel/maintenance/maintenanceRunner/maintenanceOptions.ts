import type { MaintenanceLimits } from '../../../contracts/ports/config/runtimeLimits/maintenanceLimits.ts';

/** 巡检选项（全部可注入；缺省值见各类常量）。 */
export interface MaintenanceOptions {
  /** 扫描的临时根列表（缺省 `[AttestHome.tmpRoot(), os.tmpdir()]`）。 */
  readonly tmpRoots?: readonly string[] | undefined;
  /** 会话主目录（缺省 `SessionStorageLocation.defaultDir()`）。 */
  readonly sessionsDir?: string | undefined;
  /** 归属根显式覆盖（测试注入；同时决定 tmp 根与 pid 记录目录）。 */
  readonly home?: string | undefined;
  /** 临时条目年龄阈值（毫秒；缺省 24h）。 */
  readonly olderThanMs?: number | undefined;
  /** 会话 keepNewest（缺省 `SessionGc.DEFAULT_KEEP_NEWEST`）。 */
  readonly keepNewest?: number | undefined;
  /** 会话年龄阈值（缺省 `SessionGc.DEFAULT_MAX_AGE_MS`）。 */
  readonly sessionMaxAgeMs?: number | undefined;
  /** 会话总字节上限（缺省 `SessionGc.DEFAULT_MAX_BYTES`）。 */
  readonly sessionMaxBytes?: number | undefined;
  /** 只报告不删除。 */
  readonly dryRun?: boolean | undefined;
  /** 受控时钟（测试）。 */
  readonly now?: number | undefined;
  /** 环境变量源（测试注入；缺省 `process.env`）。 */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /** 判活注入（测试；缺省真探活）。 */
  readonly aliveFn?: ((pid: number) => boolean) | undefined;
  /**
   * 运维限制段（`attestkern.json` 的 `limits.maintenance`，2026-10-30 数据化）。
   *
   * 层级：**显式选项 > 本段 > 环境变量 > `defaults/limits.json`**。env 仍由本类按旧语义解释
   * （写错忽略并回落——维护不许因一个坏环境变量停摆），见 {@link MaintenanceRunner.run}。
   */
  readonly limits?: Partial<MaintenanceLimits> | undefined;
}
