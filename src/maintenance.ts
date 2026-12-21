/**
 * 维护子路径（`@attestkern/kernel/maintenance`）。
 *
 * 提供检查点迁移、会话存档保留策略、临时产物清扫、serve 实例记录与统一巡检编排。
 *  - `CheckpointManager` 与 `GitWorkspaceSnapshot` 支持旧检查点预览、确认迁移及回滚。
 *  - `SessionStorageLocation`：会话落盘位置的单一事实源（用户级缺省 + `ATTESTKERN_SESSIONS_DIR`）；
 *  - `SessionGc`：keepNewest / 年龄 / 总量封顶 + 孤儿附件回收；
 *  - `TmpSweep`：按本仓命名空间前缀 + 超龄清理临时目录（符号链接一律跳过）；
 *  - `ServeInstance`：serve 实例记录（写/读/清扫/退役——pid 判活 + fail-closed 脏记录口径）；
 *  - `MaintenanceRunner`：四件维护的 best-effort 统一编排入口（R26 自应用侧收编）。
 *
 * 为什么放在内核而不是宿主：它们都以内核自己的存储布局（`SessionArchiveLayout`）与
 * 运维旋钮（`defaults/limits.json` 的 `maintenance` 段）为准；宿主只负责决定何时跑、
 * 是否 dry-run，不该各自再写一份目录口径。
 */
export { CheckpointManager, type CheckpointMeta } from './kernel/core/checkpointManager.ts';
export { GitWorkspaceSnapshot } from './kernel/adapters/workspace/gitWorkspaceSnapshot.ts';
export { SessionStorageLocation } from './kernel/maintenance/sessionStorageLocation.ts';
export { SessionGc, type SessionGcOptions, type SessionGcReport } from './kernel/maintenance/sessionGc.ts';
export { TmpSweep, type TmpEntry, type TmpSweepOptions, type TmpSweepReport } from './kernel/maintenance/tmpSweep.ts';
export { ServeInstance, type ServeInstanceRecord } from './kernel/maintenance/serveInstance.ts';
export { MaintenanceRunner, type MaintenanceOptions,
  type MaintenanceReport } from './kernel/maintenance/maintenanceRunner.ts';
