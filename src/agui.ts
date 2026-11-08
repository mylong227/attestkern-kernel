/**
 * AG-UI 协议适配子路径（`@omniharness/kernel/agui`）。
 *
 * 把内核的 `SessionEvent` 流映射为 AG-UI 事件，并提供独立的 HTTP/SSE 端点
 * （`POST /agui` / `POST /agui/run`、`GET /agui/health`）。运行器由宿主注入
 * （`AgUiAgentRunner`），本入口只承诺协议映射、SSE 编码与 `ServerAuthGuard`
 * 的鉴权/回环纪律——不替宿主装配 Agent。
 *
 * 2026-11-08 闭环：此前 AG-UI 整棵树从 335 个显式入口不可达（8 文件 / 约 1.65K 行），
 * 也没有专属判据；本入口把它提升为显式承诺面，判据见
 * `tests/contract/aguiServeWiring.test.ts`。
 *
 * re-export 单一真源：类型与实现的清单只在 `protocols/agui/index.ts` 维护，
 * 避免「同一份导出清单写两遍」的漂移。
 */
export * from './protocols/agui/index.ts';
