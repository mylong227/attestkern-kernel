import type { FilePatch } from "./filePatch.ts";

/** 补丁解析结果（多文件）。 */
export type PatchParseResult =
  | { readonly ok: true; readonly files: readonly FilePatch[] }
  | { readonly ok: false; readonly error: string };
