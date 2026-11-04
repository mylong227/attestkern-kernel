/**
 * 工作台视图子路径（`@omniharness/kernel/workbench-view`，浏览器安全）。
 *
 * 只含**纯投影函数**（`projectSession` / `mergeEvents`）与视图类型——零 `node:` 内建、
 * 零 I/O，可被前端打包器（Vite/webpack/esbuild）直接打包。UI 拿到 SSE 事件帧后在
 * 浏览器本地调用 `projectSession` 得到渲染状态，与服务器 `/state` 端点**同一实现同一口径**。
 *
 * 服务端设施（`WorkbenchServer` / `WorkbenchHub`，依赖 node:http）在 `./workbench` 子路径——
 * 两个子路径的分工就是这条边界：**view = 浏览器可打包；workbench = 宿主进程**。
 */
export { projectSession, mergeEvents } from './kernel/workbench/projectSession.ts';
export type { WorkbenchMessage, WorkbenchState } from './kernel/workbench/projectSession.ts';
export type { PendingAsk } from './kernel/workbench/workbenchHub.ts';
