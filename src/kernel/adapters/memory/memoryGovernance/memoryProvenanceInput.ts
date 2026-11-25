
/** 来源证据构建输入。 */
export interface MemoryProvenanceInput {
  readonly text: string;
  readonly sourceEventIds: readonly string[];
  readonly sourceTrust: 'user' | 'tool' | 'consolidated';
}
