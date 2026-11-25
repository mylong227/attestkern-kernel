import type { LineHunk } from "./lineHunk.ts";

/** 带来源标记的编辑段。 */
export interface TaggedHunk extends LineHunk {
  readonly side: 'ours' | 'theirs';
}
