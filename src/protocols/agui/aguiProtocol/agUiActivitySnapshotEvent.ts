import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** ACTIVITY_SNAPSHOT：结构化活动（工具执行 / 子代理）的完整快照。 */
export interface AgUiActivitySnapshotEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'ACTIVITY_SNAPSHOT';
  /** 活动消息 id（与文本/思考消息 id 空间互斥）。 */
  readonly messageId: string;
  /** 活动类型（本适配层使用 `TOOL_CALL` / `SUBAGENT`）。 */
  readonly activityType: string;
  /** 活动内容对象（status / toolCallId / name 等）。 */
  readonly content: Readonly<Record<string, unknown>>;
  /** 是否替换同 id 的既有活动（缺省 true，符合 AG-UI 语义）。 */
  readonly replace?: boolean;
}
