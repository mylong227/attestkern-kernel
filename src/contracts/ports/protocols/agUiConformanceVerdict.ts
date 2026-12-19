/** AG-UI 官方 1.0 事件流一致性裁决。 */
export interface AgUiConformanceVerdict {
  /** Schema 基线（摘要）与事件流是否全部合规。 */
  readonly conformant: boolean;
  /** 机读原因码。 */
  readonly reasons: readonly string[];
  /** 已复核的事件数。 */
  readonly eventCount: number;
  /** 被拒绝的未知事件类型。 */
  readonly unknownTypes: readonly string[];
}
