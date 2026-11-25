
/**
 * 基于 git 工作树差异的工作区快照适配器。
 *
 * 捕获策略（fail-closed：git 不可用或非仓库时抛错，绝不静默跳过文件回滚）：
 *   - 用 `git status --porcelain` 取会话触碰的文件集合；
 *   - 对每个 `git status` 条目：删除项取 HEAD 内容（回滚时重建），其余取**快照时刻磁盘内容**；
 *   - 未跟踪（??）或从未提交的新增文件 → content=null（回滚时删除）。
 *
 * 还原策略：仅对快照内文件手术式操作（覆盖/删除），不重置整棵树，不执行 `git checkout -- .`。
 *
 * ## 2026-10-23 硬化（数据完整性 + 内存）
 *
 * - **二进制不再按 UTF-8 往返**：PNG/PDF/压缩包等非 UTF-8 字节用 base64 原样保存，
 *   否则 `toString('utf8')` 会把非法字节替换成 U+FFFD，回滚即损坏文件。
 * - **单文件/单快照上限**：超过 {@link GitWorkspaceSnapshot.DEFAULT_MAX_FILE_BYTES} 的文件
 *   或超过总预算的文件标记 `skipped`，restore 时保留现场（不删除、不写半截）。
 * - 上限是**保护**，不是静默截断：`skipped/skipReason` 会进入快照，调用方可如实展示。
 */

/** 快照上限选项。 */
export interface GitWorkspaceSnapshotOptions {
  /** 单文件字节上限（缺省 2 MiB）。 */
  readonly maxFileBytes?: number;
  /** 单次快照总字节上限（缺省 32 MiB）。 */
  readonly maxTotalBytes?: number;
}
