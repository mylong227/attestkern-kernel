/** hunk 头解析结果。 */
export interface HunkHeader {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newCount: number;
}
