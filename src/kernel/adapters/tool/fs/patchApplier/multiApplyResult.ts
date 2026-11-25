
/** 多文件应用结果。 */
export type MultiApplyResult =
  | {
      readonly ok: true;
      readonly outputs: readonly { readonly targetFile: string; readonly content: string }[];
    }
  | { readonly ok: false; readonly error: string };
