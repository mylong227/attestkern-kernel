/** 只读说明现有检查点能影响哪些文件，不能作为恢复授权。 */
export interface CheckpointPreview {
  readonly sessionId: string;
  readonly mode: 'rollback' | 'files';
  /** 本次明确排除的快照条目与范围外写入。 */
  readonly ignored?: readonly string[];
  readonly label: string;
  /** 仅可确认本次无冲突的完整范围，任何重新预览都会替换旧标识。 */
  readonly previewId?: string;
  readonly targetEventCount: number;
  readonly currentEventCount: number;
  /** 按会话事件身份核对目标是否为当前历史前缀。 */
  readonly history: 'prefix' | 'ahead' | 'diverged';
  readonly pendingRecovery: boolean;
  readonly coverage: 'events-only' | 'partial' | 'unavailable';
  readonly entries: readonly {
    readonly path: string;
    readonly action: 'keep' | 'would-write' | 'would-delete' | 'skipped' | 'conflict';
  }[];
  /** 旧快照只记录目标值，没有代理写后归属和索引连续性证据。 */
  readonly automaticRestore: false;
}
