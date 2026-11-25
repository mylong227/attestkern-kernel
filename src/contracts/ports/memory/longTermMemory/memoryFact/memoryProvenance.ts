
/** 一条事实的来源证据（记忆治理：可追溯、可去重、可墓碑）。 */
export interface MemoryProvenance {
  /** 来源会话事件 id（可为空：旧事实/手工导入）。 */
  readonly sourceEventIds: readonly string[];
  /** 事实文本的 SHA-256（去重/篡改检测）。 */
  readonly contentHash: string;
  /** 来源信任档：user / tool / consolidated。 */
  readonly sourceTrust: 'user' | 'tool' | 'consolidated';
}
