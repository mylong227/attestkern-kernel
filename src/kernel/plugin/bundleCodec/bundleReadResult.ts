
/** 读取结论：成功给文件表，失败给可读原因。 */
export type BundleReadResult =
  | { readonly ok: true; readonly files: ReadonlyMap<string, string> }
  | { readonly ok: false; readonly reason: string };
