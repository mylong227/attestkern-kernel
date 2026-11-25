
/** 打开结果。 */
export type RequestStateOpen =
  { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly reason: string };
