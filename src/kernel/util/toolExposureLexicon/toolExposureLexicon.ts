import { bootstrapTexts } from '../bootstrapTexts.ts';
import { TextCatalog, textCatalog } from '../textCatalog.ts';
import type { ToolCategory } from '../../core/api/projection.ts';
import type { ToolExposureReasonKey } from './toolExposureReasonKey.ts';
import type { ToolExposureLexiconData } from './toolExposureLexiconData.ts';
import { REGISTERED_TOOL_NAMES, toolExposureShape } from './toolExposureLexiconValues.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 词表只在装配时读取和校验，规划器复用不可变快照。 */
export class ToolExposureLexicon {
  private readonly groups: readonly ToolCategory[];
  private readonly reasons: Readonly<ToolExposureLexiconData['reasons']>;

  public constructor(catalog: TextCatalog) {
    const data = catalog.load('tool-exposure', toolExposureShape, bootstrapTexts.get('toolExposure.shapeHint'));
    this.validate(data);
    this.groups = Object.freeze(data.categories.map(({ id, hint, keywords, tools }) => Object.freeze({
      id, hint, keywords: Object.freeze([...keywords]), tools: Object.freeze([...tools]),
    })));
    this.reasons = Object.freeze({ ...data.reasons });
  }

  public categories(): readonly ToolCategory[] {
    return this.groups;
  }

  public reason(key: ToolExposureReasonKey, values: Record<string, string> = {}): string {
    return TextCatalog.replace(this.reasons[key], values);
  }

  /**
   * 语义复核：id 唯一、关键词非空、工具名已登记。
   *
   * @param data 已通过形状守卫的数据。
   * @throws 任一条不满足时抛出（fail-closed，避免词表静默失真）。
   */
  private validate(data: ToolExposureLexiconData): void {
    const ids = new Set<string>();
    for (const category of data.categories) {
      if (category.id.trim() === '') {
        throw new AttestError(ErrorCode.CONFIG_ERROR, bootstrapTexts.get('toolExposure.emptyId'));
      }
      if (ids.has(category.id)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, bootstrapTexts.get('toolExposure.duplicateId', { id: category.id }));
      }
      ids.add(category.id);
      if (category.keywords.length === 0) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, bootstrapTexts.get('toolExposure.noKeywords', { id: category.id }));
      }
      for (const tool of category.tools) {
        if (!REGISTERED_TOOL_NAMES.has(tool)) {
          throw new AttestError(ErrorCode.CONFIG_ERROR,
            bootstrapTexts.get('toolExposure.unknownTool', {
              category: category.id,
              tool,
            }),
          );
        }
      }
    }
    if (data.categories.length === 0) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, bootstrapTexts.get('toolExposure.emptyCategories'));
    }
  }
}

export const toolExposureLexicon = new ToolExposureLexicon(textCatalog);
