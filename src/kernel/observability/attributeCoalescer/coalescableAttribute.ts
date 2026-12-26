/** 最小只读属性形状（兼容 OTLP `{key, value:{stringValue}}` 与任意带键值的观测面）。 */
export interface CoalescableAttribute {
  readonly key: string;
  readonly value: unknown;
}
