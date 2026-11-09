import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { Shape } from '../util/shapeGuard.ts';
import { TextCatalog } from '../util/textCatalog.ts';
import { BootstrapTexts } from '../util/bootstrapTexts.ts';

/** 工具类别：一组语义相近的工具 + 触发它的中英文关键词。 */
export interface ToolCategory {
  /** 类别 id（用于 `reason` 与可观测量，须稳定）。 */
  readonly id: string;
  /** 中文一句话说明该类别的用途（进 `reason`，供人读）。 */
  readonly hint: string;
  /** 触发关键词（中英混排；大小写不敏感）。 */
  readonly keywords: readonly string[];
  /** 归属该类别的工具名（须是 {@link TOOL_NAMES} 的已登记值）。 */
  readonly tools: readonly string[];
}

/** `defaults/tool-exposure.json` 的声明式形状（缺键/错型 fail-closed）。 */
const toolExposureShape = Shape.objectOf({
  categories: Shape.arrayOf(
    Shape.objectOf({
      id: Shape.isString,
      hint: Shape.isString,
      keywords: Shape.arrayOf(Shape.isString),
      tools: Shape.arrayOf(Shape.isString),
    }),
  ),
  reasons: Shape.objectOf({
    noTools: Shape.isString,
    noCategoryHit: Shape.isString,
    matched: Shape.isString,
  }),
});

/** 从形状守卫提取已收窄类型。 */
type InferShape<C> = C extends (value: unknown) => value is infer T ? T : never;

/** 已校验的类别词表数据。 */
export type ToolExposureLexiconData = InferShape<typeof toolExposureShape>;

/** 规划理由文案键。 */
export type ToolExposureReasonKey = keyof ToolExposureLexiconData['reasons'];

/** 已登记的工具名集合（用于词表引用校验）。 */
const REGISTERED_TOOL_NAMES: ReadonlySet<string> = new Set<string>(Object.values(TOOL_NAMES));

/**
 * 工具暴露词表（`defaults/tool-exposure.json`）：类别 → 提示语/关键词/工具名 + 判定理由文案。
 *
 * ## 为什么外置
 *
 * 这份词表是**数据**：新增类别、补一个口语触发词、调整某类工具，都不该改代码重新发布
 * （与 `interjection.json` 同一条纪律）。词表若留在 `.ts`，任务文本的口语变体每漏一个词，
 * 就会把整类工具误降级为延迟加载——这是「改一处要动五个文件」之外的另一种隐形成本。
 *
 * ## 关键词为什么偏宽（保留历史裁决，不要据「词太泛」直接删）
 *
 * `files` 类把 `create/new/html/svg` 等**创建意向词**一并收进：任务说「创建一个 HTML」时
 * 不含「文件/写」二字，若只收「文件/写」，整类会被延迟，模型连 `write_file` 都看不见
 * （2026-10-19 鹈鹕会话实测：33 → 17，写文件工具全被藏，模型改用 `run_code` + `node -e`，
 * 被沙箱连续拒绝 5 次、5.5 分钟零产出）。同理单字「改」覆盖「把它改掉」这类口语。
 * 按本模块「宁可多给不可少给」的护栏，多给只是多几百 token，少给是能力损伤。
 *
 * ## fail-closed 口径
 *
 * - 形状不符（缺 `categories` / `reasons`、关键词不是字符串数组）→ 抛错；
 * - 类别 id 重复、关键词为空、`tools` 引用了 {@link TOOL_NAMES} 之外的名字 → 抛错。
 *
 * 最后一条尤其重要：词表里写错工具名不会「少给一个工具」那么简单，它会让该工具**恒可见**
 * （未登记 ⇒ 恒可见护栏），表面上更保守，实际让类别表悄悄失真。
 */
export class ToolExposureLexicon {
  private constructor() {}

  /** 已校验数据（进程内只读一次）。 */
  private static data: ToolExposureLexiconData | undefined;

  /** 取已校验词表（首次读盘 + 形状/语义校验）。 */
  public static load(): ToolExposureLexiconData {
    if (ToolExposureLexicon.data !== undefined) {
      return ToolExposureLexicon.data;
    }
    const raw = TextCatalog.load(
      'tool-exposure',
      toolExposureShape,
      BootstrapTexts.get('toolExposure.shapeHint'),
    );
    ToolExposureLexicon.validate(raw);
    ToolExposureLexicon.data = raw;
    return raw;
  }

  /** 默认类别表（供 {@link ToolExposurePlanner} 兜底）。 */
  public static categories(): readonly ToolCategory[] {
    return ToolExposureLexicon.load().categories;
  }

  /** 判定理由文案（`{name}` 占位符由调用方提供）。 */
  public static reason(key: ToolExposureReasonKey, values: Record<string, string> = {}): string {
    return TextCatalog.replace(ToolExposureLexicon.load().reasons[key], values);
  }

  /**
   * 语义复核：id 唯一、关键词非空、工具名已登记。
   *
   * @param data 已通过形状守卫的数据。
   * @throws 任一条不满足时抛出（fail-closed，避免词表静默失真）。
   */
  private static validate(data: ToolExposureLexiconData): void {
    const ids = new Set<string>();
    for (const category of data.categories) {
      if (category.id.trim() === '') {
        throw new Error(BootstrapTexts.get('toolExposure.emptyId'));
      }
      if (ids.has(category.id)) {
        throw new Error(BootstrapTexts.get('toolExposure.duplicateId', { id: category.id }));
      }
      ids.add(category.id);
      if (category.keywords.length === 0) {
        throw new Error(BootstrapTexts.get('toolExposure.noKeywords', { id: category.id }));
      }
      for (const tool of category.tools) {
        if (!REGISTERED_TOOL_NAMES.has(tool)) {
          throw new Error(
            BootstrapTexts.get('toolExposure.unknownTool', {
              category: category.id,
              tool,
            }),
          );
        }
      }
    }
    if (data.categories.length === 0) {
      throw new Error(BootstrapTexts.get('toolExposure.emptyCategories'));
    }
  }
}
