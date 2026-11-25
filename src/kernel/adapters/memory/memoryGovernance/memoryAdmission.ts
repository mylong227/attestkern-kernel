
/** 记忆写入准入结论。 */
export interface MemoryAdmission {
  readonly ok: boolean;
  readonly reason?: 'empty' | 'importance' | 'duplicate' | 'injection' | undefined;
}
