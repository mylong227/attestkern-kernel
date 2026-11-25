
/** 判定依据（透传给 UI / 日志，便于解释"为什么被打断"）。 */
export type InterjectionReason =
  | 'attachment-only'
  | 'interrupt-marker'
  | 'related-marker'
  | 'acknowledgement'
  | 'lexical-overlap'
  | 'new-topic';
