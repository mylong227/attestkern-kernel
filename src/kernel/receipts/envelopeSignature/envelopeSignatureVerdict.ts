
/** 信封验签结论（结构化，不直接绑某一问题码类型）。 */
export type EnvelopeSignatureVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'UNPROVEN_ORIGIN' | 'SIGNATURE_INVALID'; readonly detail: string };
