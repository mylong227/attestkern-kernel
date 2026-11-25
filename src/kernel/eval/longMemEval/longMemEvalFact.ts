
export interface LongMemEvalFact {
  /** 事实文本。 */
  readonly text: string;
  /** 信任标注（可选）。 */
  readonly trust?: 'trusted' | 'untrusted' | undefined;
}
