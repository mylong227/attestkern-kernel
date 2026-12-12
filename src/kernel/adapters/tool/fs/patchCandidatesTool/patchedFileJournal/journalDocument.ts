import type { PatchedFileJournalEntry } from "./patchedFileJournalEntry.ts";

/** 日志文件内容（版本化，便于后续演进）。 */
export interface JournalDocument {
  readonly version: 1;
  readonly entries: readonly PatchedFileJournalEntry[];
}
