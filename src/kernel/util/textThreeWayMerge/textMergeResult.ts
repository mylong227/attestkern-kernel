import type { TextMergeConflict } from "./textMergeConflict.ts";

/** 合并结果。 */
export type TextMergeResult =
  | { readonly ok: true; readonly content: string }
  | {
      readonly ok: false;
      readonly reason: 'conflict' | 'too-large';
      readonly conflicts: readonly TextMergeConflict[];
    };
