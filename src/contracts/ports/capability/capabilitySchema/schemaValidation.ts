
/** 结构校验结论（fail-closed：`ok: false` 必须带**可行动**的原因，进审计与错误消息）。 */
export type SchemaValidation =
  { readonly ok: true } | { readonly ok: false; readonly reason: string };
