import type { ToolCategory } from '../../util/toolExposureLexicon/toolCategory.ts';

/**
 * 预编译后的类别（避免在**热路径**上重复构造正则）。
 *
 * `ascii` 是同类 ASCII 关键词合并成的单条交替正则（含词边界）；`substrings` 是含非 ASCII 的
 * 关键词（CJK 等），按子串匹配。
 */
export interface CompiledCategory {
  /** 对应的原始类别（命中后直接回传，保持对外可见的类别对象不变）。 */
  readonly source: ToolCategory;
  /** ASCII 关键词的合并交替正则；无 ASCII 关键词时为 null。 */
  readonly ascii: RegExp | null;
  /** 含非 ASCII 的关键词（按子串匹配）。 */
  readonly substrings: readonly string[];
}
