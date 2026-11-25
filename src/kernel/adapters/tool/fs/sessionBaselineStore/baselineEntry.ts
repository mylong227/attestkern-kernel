
/** 单条基线条目。 */
export interface BaselineEntry {
  readonly path: string;
  readonly owner: string;
  readonly text: string;
  readonly bytes: number;
}
