import type { AttributeCoalesceField } from '../../contracts/ports/telemetry/attributeCoalesceField.ts';
import type { AttributeCoalesceResult } from '../../contracts/ports/telemetry/attributeCoalesceResult.ts';
import type { CoalescableAttribute } from '../../contracts/ports/telemetry/coalescableAttribute.ts';

/**
 * 新旧字段归并（P1-D 可观测性字段漂移，`gen_ai.system` → `gen_ai.provider.name`）。
 *
 * 铁律「COALESCE 不求和」：新键（primary）存在且非空即取其值；只有新键缺失/空才回落旧键；
 * 两键并存取**新值**，并置 `conflict=true` 供告警——绝不把两个提供方名称拼接或相加。
 * 值只接受非空字符串；非字符串/空串视为该键不存在（fail-closed，不臆造观测值）。
 */
export class AttributeCoalescer {
  /** 纯静态类：禁止实例化。 */
  /* v8 ignore next */
  private constructor() {}

  /** 从属性数组归并一个字段对。 */
  public static coalesce(
    attributes: readonly CoalescableAttribute[] | undefined,
    field: AttributeCoalesceField,
  ): AttributeCoalesceResult {
    const list: readonly unknown[] = Array.isArray(attributes) ? attributes : [];
    let primary: string | undefined;
    let legacy: string | undefined;
    for (const candidate of list) {
      if (candidate === null || typeof candidate !== 'object') continue;
      const attr = candidate as CoalescableAttribute;
      if (typeof attr.key !== 'string') continue;
      const value = AttributeCoalescer.stringValue(attr.value);
      if (value === undefined) continue;
      if (attr.key === field.primary && primary === undefined) primary = value;
      else if (attr.key === field.legacy && legacy === undefined) legacy = value;
    }
    if (primary !== undefined) {
      return { value: primary, source: 'primary', conflict: legacy !== undefined && legacy !== primary };
    }
    if (legacy !== undefined) {
      return { value: legacy, source: 'legacy', conflict: false };
    }
    return { value: undefined, source: 'none', conflict: false };
  }

  /** 提取非空字符串值（兼容 stringValue / 裸字符串）。 */
  private static stringValue(value: unknown): string | undefined {
    if (typeof value === 'string') return value.trim() === '' ? undefined : value;
    if (value !== null && typeof value === 'object') {
      const inner = (value as { readonly stringValue?: unknown }).stringValue;
      if (typeof inner === 'string' && inner.trim() !== '') return inner;
    }
    return undefined;
  }
}
