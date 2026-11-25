import type { AatRecord } from "./aatRecord.ts";

/** 构建结果。 */
export interface BuildAatResult {
  readonly records: readonly AatRecord[];
  readonly sessionHash: string;
}
