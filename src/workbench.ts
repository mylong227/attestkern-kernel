/**
 * 工作台接入子路径（`@omniharness/kernel/workbench`，m6-workbench-bridge）。
 *
 * UI 只做呈现所需的全部内核侧设施：
 *  - `WorkbenchServer`：SSE 事件直播（`Last-Event-ID`=seq 断线续传）+ 状态投影端点 +
 *    提问回答端点 + 审计包复核端点（Bearer 鉴权、非回环绑定强制令牌）；
 *  - `WorkbenchHub`：`EventPort` + `UserResponder` 双端口——注入 `ConfigFactory` 的
 *    `events` 与 `userResponder` 即完成内核侧接线；
 *  - `projectSession` / `WorkbenchState`：事件流 → 视图状态的确定性投影（前端零事件语义知识）。
 *
 * 最小接线（宿主进程三行）：
 * ```ts
 * const wb = WorkbenchServer.create({ storage, http: { host: '127.0.0.1', port: 0 } });
 * ConfigFactory.build({ storage, events: wb.hub, userResponder: wb.hub, ... });
 * await wb.listen();
 * ```
 */
export { WorkbenchServer } from './kernel/workbench/workbenchServer.ts';
export type {
  WorkbenchServerOptions,
  WorkbenchListenAddress,
} from './kernel/workbench/workbenchServer.ts';
export { WorkbenchHub } from './kernel/workbench/workbenchHub.ts';
export type {
  WorkbenchHubOptions,
  PendingAsk,
  SessionInfo,
  SessionListener,
} from './kernel/workbench/workbenchHub.ts';
export { projectSession, mergeEvents } from './kernel/workbench/projectSession.ts';
export type { WorkbenchMessage, WorkbenchState } from './kernel/workbench/projectSession.ts';
