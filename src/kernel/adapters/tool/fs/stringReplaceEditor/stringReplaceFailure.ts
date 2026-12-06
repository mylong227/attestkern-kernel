/** 替换失败的结果（未改动任何内容）。 */
export interface StringReplaceFailure {
  readonly ok: false;
  /** 可读失败原因。 */
  readonly error: string;
}
