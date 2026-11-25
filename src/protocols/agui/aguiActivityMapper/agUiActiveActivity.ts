
/** 已开始但尚未结束的活动（工具调用 id → 活动消息标识）。 */
export interface AgUiActiveActivity {
  /** 活动消息 id。 */
  readonly messageId: string;
  /** 活动类型。 */
  readonly activityType: string;
}
