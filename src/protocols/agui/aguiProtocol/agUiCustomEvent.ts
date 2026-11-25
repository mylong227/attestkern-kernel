import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** CUSTOM：应用自定义事件（question / turn_diff / usage 等）。 */
export interface AgUiCustomEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'CUSTOM';
  /** 自定义事件名。 */
  readonly name: string;
  /** 事件值。 */
  readonly value: unknown;
}
