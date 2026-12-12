import type { TelemetryKind } from './telemetryKind.ts';
import type { TelemetryProvenance } from './telemetryProvenance.ts';

/**
 * 单条长期运行观测。
 *
 * ## 链字段的读取纪律（R4/p01-4，fail-closed）
 * `seq`/`prev`/`hash` 可选只是**写入侧兼容**（旧格式日志没有哈希链），不代表读取侧可以
 * 接受「有内容却没有链字段」的记录：任何读路径必须先过 `AuditChainFieldGuard`
 * （`kernel/observability`）——缺字段即拒绝（`CHAIN_FIELDS_MISSING`），一条都没有则标
 * 不可校验（`CHAIN_FIELDS_ABSENT`，不是健康）。原因同 {@link TelemetryChainReport}：
 * 能改这份日志的角色，正是哈希链要防的角色。
 */
export interface RuntimeObservation {
  /** 观测唯一 id（未提供时由 sink 生成）。 */
  readonly id: string;
  /** ISO 时间戳。 */
  readonly ts: string;
  /** 观测种类。 */
  readonly kind: TelemetryKind;
  /** 算子 / 子系统标识，如 `confinement` / `oobleck` / `heatAnnealer` / `evolutionGate` / `spark-controller` / `suite`。 */
  readonly operator: string;
  /** 与参数收紧相关的配置快照子集（不含密钥 / 内容）。 */
  readonly configSnapshot: Readonly<Record<string, unknown>>;
  /** 实测指标（数值），用于后续统计与收紧判定。 */
  readonly metrics: Readonly<Record<string, number>>;
  /** 运维裁决：pass / fail / constrained。 */
  readonly verdict?: 'pass' | 'fail' | 'constrained';
  /** 数据来源（诚实边界：收紧算法只认 production）。 */
  readonly provenance: TelemetryProvenance;
  /** 哈希链序号（从 1 递增，写入后才有值；读取侧缺此字段按上一条纪律处理）。 */
  readonly seq?: number;
  /** 上一条记录哈希（首条为创世前驱）。 */
  readonly prev?: string;
  /** 本条哈希 = SHA256(prev ‖ canonical(本条))。 */
  readonly hash?: string;
}
