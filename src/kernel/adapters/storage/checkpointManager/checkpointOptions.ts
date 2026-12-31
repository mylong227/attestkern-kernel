import type { FileSnapshot } from '../../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import type { LiveSessionRewindPort } from "../../../../contracts/ports/runtime/liveSessionRewindPort.ts";
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkspaceSnapshotPort } from '../../../../contracts/ports/tool/workspaceSnapshot/workspaceSnapshotPort.ts';
import type { LiveSessionRewindRegistryFactory } from '../../../core/api/rewind.ts';

/** 检查点管理器选项。 */
export interface CheckpointOptions {
  /** 宿主对预览与提交实际使用的历史执行组织校验。 */
  readonly assertHistory?: (events: readonly SessionEvent[]) => void;
  /** 恢复后同步废弃文件视图，失败时保留日志供重启处理。 */
  readonly changes?: (sessionId: string) => NonNullable<FileSnapshot['turnBoundary']>['changes'] | undefined;
  readonly filesChanged?: (sessionId: string, paths: readonly string[]) => void;
  readonly historyChanged?: (sessionId: string) => void;
  readonly now?: () => string;
  /** 工作区快照端口（注入后检查点具备文件级回滚能力）。 */
  readonly snapshotter?: WorkspaceSnapshotPort;
  /** 工作区根（供文件快照定位）。 */
  readonly workspaceRoot?: string;
  /** 文件快照持久化目录。缺省在工作区 .attestkern-checkpoints 下按存储隔离。 */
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
  /**
   * 回卷登记表工厂（构造注入；缺省用进程级共享实例）。
   *
   * 同一 storage 经本 factory 恒取同一 registry——检查点工具与在跑会话必须共享内存事件源。
   * 组合根可注入独立 factory 实现并行 Runtime 隔离；测试据此隔离，不再写静态字段/reset。
   */
  readonly registryFactory?: LiveSessionRewindRegistryFactory | undefined;
}
