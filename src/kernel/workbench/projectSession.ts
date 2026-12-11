/**
 * 会话状态投影（m6-workbench-bridge 的「现呈」核心）。
 *
 * `SessionEvent[] → WorkbenchState`：**纯静态、确定性**——UI 渲染所需的全部视图状态
 * （消息流、工具结果、待办、计划、用量、回滚说明、挂起提问）一次投影到位，
 * 前端零事件语义知识。同输入两次投影逐字节相同（同 M5 判据纪律）。
 *
 * 投影口径（与 `contextAssembler` 的模型面互补，这是**人看**的面）：
 *  - `user` / `assistant` / `system` → 消息（reasoning 挂到紧随的 assistant）；
 *  - `tool_call` 只登记 callId→工具名；`tool_result` 出结果时合成 tool 消息（带 ok / 文件名）；
 *  - `question` → 提示性 notice（live 的 pendingAsk 由 hub 提供，事件流里不推断）；
 *  - `todo` / `plan` / `model`(用量) / `turn_diff` / `rollback` → 各自的聚合字段；
 *  - 压缩游标（`ATTESTKERN_COMPACTION_V1` 前缀的 system）是内部记账，投影剔除——与模型面同一处理；
 *    检索供给审计（`ATTESTKERN_RETRIEVAL_V1`，M60）同型剔除。
 */
export type { ProjectSessionLabels } from "./projectSession/projectSessionLabels.ts";
export { SessionProjector } from "./projectSession/sessionProjector.ts";
export type { WorkbenchMessage } from "./projectSession/workbenchMessage.ts";
export type { WorkbenchState } from "./projectSession/workbenchState.ts";
