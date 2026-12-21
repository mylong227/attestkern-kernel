/**
 * AG-UI 协议适配子路径（`@attestkern/kernel/agui`）。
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
 * 类型和实现来自协议模块。此处逐项声明包的公开接口，模块新增符号需单独评审后再公开。
 */
export { AgUiConformanceVerifier, AgUiEventMapper, AgUiEventStream, AgUiHttpServer } from './protocols/agui/index.ts';
export type { AgUiActivityDeltaEvent, AgUiActivitySnapshotEvent, AgUiAgentRunner, AgUiBaseEvent, AgUiConformanceVerdict,
  AgUiCustomEvent, AgUiEvent, AgUiEventType, AgUiHttpServerOptions, AgUiJsonPatchAddOperation,
  AgUiJsonPatchCopyOperation, AgUiJsonPatchMoveOperation, AgUiJsonPatchOperation, AgUiJsonPatchRemoveOperation,
  AgUiJsonPatchReplaceOperation, AgUiJsonPatchTestOperation, AgUiMessagesSnapshotEvent, AgUiRawEvent,
  AgUiReasoningContentEvent, AgUiReasoningEndEvent, AgUiReasoningStartEvent, AgUiRunErrorEvent, AgUiRunFinishedEvent,
  AgUiRunInput, AgUiRunStartedEvent, AgUiSchemaBaseline, AgUiStateDeltaEvent, AgUiStateSnapshotEvent,
  AgUiStepFinishedEvent, AgUiStepStartedEvent, AgUiTextMessageContentEvent, AgUiTextMessageEndEvent,
  AgUiTextMessageStartEvent, AgUiToolCallArgsEvent, AgUiToolCallEndEvent, AgUiToolCallResultEvent,
  AgUiToolCallStartEvent } from './protocols/agui/index.ts';
