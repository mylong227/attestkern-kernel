/**
 * 压缩事件标记（**单一来源**）。
 *
 * 写回事件日志的 system 消息以此前缀开头；读取侧（上下文组装、工作台投影）据此识别
 * 「内部记账、不进模型/人面」。此前字面量在 `contextCompactor` 与 `projectSession` 各写一份，
 * 改一处就会让另一侧把压缩游标当普通系统消息投影出去。
 *
 * 住在 contracts 是因为消费方横跨 `context/` 与 `workbench/`（后者还要保持零 `node:` 依赖）。
 */
export const COMPACTION_MARKER = 'ATTESTKERN_COMPACTION_V1';
