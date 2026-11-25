
/**
 * 暂存记录动作（m6-replay-deterministic）：闭包 + 类别标记。
 *
 * kind 供成功回滚的墓碑过滤（tool_call/tool_result 丢弃，只落 rollback）。
 */
export interface StagedRecord {
  /** 记录动作类别。 */
  readonly kind: 'toolCall' | 'toolResult' | 'rollback';
  /** 真正落事件的闭包（执行时调用）。 */
  readonly run: () => void;
}
