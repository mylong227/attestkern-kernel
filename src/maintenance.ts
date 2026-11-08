/**
 * 维护子路径（`@omniharness/kernel/maintenance`）。
 *
 * 只暴露**会话存档保留策略**与**本仓临时产物清扫**这两件通用维护能力：
 *  - `SessionStorageLocation`：会话落盘位置的单一事实源（用户级缺省 + `OMNI_SESSIONS_DIR`）；
 *  - `SessionGc`：keepNewest / 年龄 / 总量封顶 + 孤儿附件回收；
 *  - `TmpSweep`：按本仓命名空间前缀 + 超龄清理临时目录（符号链接一律跳过）。
 *
 * 为什么放在内核而不是宿主：三者都以内核自己的存储布局（`SessionArchiveLayout`）与
 * 运维旋钮（`defaults/limits.json` 的 `maintenance` 段）为准；宿主只负责决定何时跑、
 * 是否 dry-run，不该各自再写一份目录口径。
 */
export { SessionStorageLocation } from './kernel/maintenance/sessionStorageLocation.ts';
export { SessionGc } from './kernel/maintenance/sessionGc.ts';
export type { SessionGcOptions, SessionGcReport } from './kernel/maintenance/sessionGc.ts';
export { TmpSweep } from './kernel/maintenance/tmpSweep.ts';
export type {
  TmpEntry,
  TmpSweepOptions,
  TmpSweepReport,
} from './kernel/maintenance/tmpSweep.ts';
