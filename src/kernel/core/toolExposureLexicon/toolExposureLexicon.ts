import { BootstrapTexts } from "../../util/bootstrapTexts.ts";
import { TextCatalog } from "../../util/textCatalog.ts";
import type { ToolCategory } from "../toolExposureLexicon/toolCategory.ts";
import type { ToolExposureReasonKey } from "../toolExposureLexicon/toolExposureReasonKey.ts";
import type { ToolExposureLexiconData } from "./toolExposureLexiconData.ts";
import { REGISTERED_TOOL_NAMES, toolExposureShape } from "./toolExposureLexiconValues.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

export class ToolExposureLexicon {
  /** 纯静态类：全部入口均为 static，任何路径都不会实例化。 */
  /* v8 ignore next 1 */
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
        throw new AttestError(ErrorCode.CONFIG_ERROR, BootstrapTexts.get('toolExposure.emptyId'));
      }
      if (ids.has(category.id)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, BootstrapTexts.get('toolExposure.duplicateId', { id: category.id }));
      }
      ids.add(category.id);
      if (category.keywords.length === 0) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, BootstrapTexts.get('toolExposure.noKeywords', { id: category.id }));
      }
      for (const tool of category.tools) {
        if (!REGISTERED_TOOL_NAMES.has(tool)) {
          throw new AttestError(ErrorCode.CONFIG_ERROR, 
            BootstrapTexts.get('toolExposure.unknownTool', {
              category: category.id,
              tool,
            }),
          );
        }
      }
    }
    if (data.categories.length === 0) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, BootstrapTexts.get('toolExposure.emptyCategories'));
    }
  }
}
