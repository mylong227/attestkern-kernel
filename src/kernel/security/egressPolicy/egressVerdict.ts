
/** 出站判定。 */
export type EgressVerdict =
  { readonly blocked: false } | { readonly blocked: true; readonly reason: string };
