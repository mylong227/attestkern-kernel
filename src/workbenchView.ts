/**
 * 工作台视图子路径（`@attestkern/kernel/workbench-view`，浏览器安全）。
 *
 * 只含**纯投影函数**（`SessionProjector.project` / `mergeEvents`）与视图类型——零 `node:` 内建、
 * 零 I/O，可被前端打包器（Vite/webpack/esbuild）直接打包。UI 拿到 SSE 事件帧后在
 * 浏览器本地调用 `SessionProjector.project` 得到渲染状态，与服务器 `/state` 端点**同一实现同一口径**。
 *
 * 服务端设施（`WorkbenchServer` / `WorkbenchHub`，依赖 node:http）在 `./workbench` 子路径——
 * 两个子路径的分工就是这条边界：**view = 浏览器可打包；workbench = 宿主进程**。
 */
export { SessionProjector } from './kernel/workbench/projectSession/sessionProjector.ts';
export type { WorkbenchMessage } from './kernel/workbench/projectSession/workbenchMessage.ts';
export type { WorkbenchState } from './kernel/workbench/projectSession/workbenchState.ts';
export type { PendingAsk } from './kernel/workbench/workbenchHub.ts';
// 提问/回答的视图契约随子路径一起导出：浏览器侧渲染弹窗只需要这些类型，不必为了一个
// 类型去依赖 workbench 服务器入口。
export type { AskAnswer } from './contracts/ports/runtime/userResponder/askAnswer.ts';
export type { AskOption } from './contracts/ports/runtime/userResponder/askOption.ts';
export type { AskQuestion } from './contracts/ports/runtime/userResponder/askQuestion.ts';
