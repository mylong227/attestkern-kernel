import type { AgUiEventType } from "../aguiProtocol.ts";

/** 所有事件的公共字段。 */
export interface AgUiBaseEvent {
  /** 事件类型（判别字段）。 */
  readonly type: AgUiEventType;
  /** 事件产生时间（毫秒时间戳）。 */
  readonly timestamp?: number;
  /** 原始事件（可选，透传用）。 */
  readonly rawEvent?: unknown;
}
