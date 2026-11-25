
/** 搜索范围解析结果。 */
export type ScopeResult =
  | {
      readonly ok: true;
      readonly root: string;
      readonly subdir?: string;
      readonly singleFile?: string;
    }
  | { readonly ok: false; readonly error: string };
