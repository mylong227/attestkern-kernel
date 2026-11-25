
/** 效果日志损坏/重复写入（fail-closed）。 */
export class EffectJournalError extends Error {
  public readonly code = 'EFFECT_JOURNAL_INVALID';

  /**
   * @param detail 可读细节。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'EffectJournalError';
  }
}
