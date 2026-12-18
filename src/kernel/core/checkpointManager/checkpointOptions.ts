import type { LiveSessionRewindPort } from "../../../contracts/ports/runtime/liveSessionRewindPort.ts";
import type { WorkspaceSnapshotPort } from '../../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';

/** 检查点管理器选项。 */
export interface CheckpointOptions {
  /** 工作区快照端口（注入后检查点具备文件级回滚能力）。 */
  readonly snapshotter?: WorkspaceSnapshotPort;
  /** 工作区根（供文件快照定位）。 */
  readonly workspaceRoot?: string;
  /** 文件快照持久化目录（默认 `<workspaceRoot>/.attestkern-checkpoints`）。 */
  readonly stateDir?: string;
  /**
   * 每会话保留的文件快照个数（缺省 {@link CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOTS}）。
   *
   * 只在注入 `snapshotter` 的显式检查点路径生效；纯事件检查点（自动检查点）不触发文件清理，
   * 避免自动检查点把用户显式打的文件快照淘汰掉。
   */
  readonly maxFileSnapshots?: number;
  /** 每会话文件快照总字节上限（缺省 {@link CheckpointManager.DEFAULT_MAX_FILE_SNAPSHOT_BYTES}）。 */
  readonly maxFileSnapshotBytes?: number;
  /**
   * 在跑会话的事件流回卷端口（缺省取存储实例的登记表 `LiveSessionRewindRegistry`）。
   *
   * 为什么必须有（2026-10-03 登记的 P1 缺陷）：回滚只写磁盘时，运行中会话的内存日志仍是全量，
   * 下一步 write-behind 落盘会把回滚**原样覆盖**——用户看到「已回滚」而历史没变。回卷端口把
   * 内存事实源与派生态（检索索引 / 事件持久化器）一并对齐。
   */
  readonly rewind?: LiveSessionRewindPort | undefined;
}
