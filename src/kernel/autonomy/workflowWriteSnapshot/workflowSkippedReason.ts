
/**
 * 声明写集跳过原因（机读码）。
 *
 * - `directory`：声明的是目录（无法按文件快照）；
 * - `wildcard`：含 `*` / `?` 通配符；
 * - `outside-workspace`：解析后越出工作区；
 * - `unreadable`：捕获期读不到内容（不制造「回滚到半截」的假象）；
 * - `missing-content`：快照条目缺少内容（防御性，正常路径不可达）；
 * - `restore-failed`：回滚期写回/删除失败。
 */
export type WorkflowSkippedReason =
  | 'directory'
  | 'wildcard'
  | 'outside-workspace'
  | 'unreadable'
  | 'missing-content'
  | 'restore-failed';
