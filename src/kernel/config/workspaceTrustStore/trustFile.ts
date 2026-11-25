import type { TrustEntry } from "./trustEntry.ts";

/** trust.json 的磁盘形态。 */
export interface TrustFile {
  readonly version: 1;
  readonly workspaces: Record<string, TrustEntry>;
}
