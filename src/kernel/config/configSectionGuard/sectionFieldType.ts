/** 未迁入切片的配置段使用的字段类型。 */
export type SectionFieldType =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'string' }
  | { readonly kind: 'positiveInt' };
