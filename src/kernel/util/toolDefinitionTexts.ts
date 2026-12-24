import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { BootstrapTexts } from './bootstrapTexts.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { TextCatalog } from './textCatalog.ts';

const stringTable = Shape.recordOf(Shape.isString);

/** 按工具名和参数路径读取工具定义文案。 */
export class ToolDefinitionTexts {
  private readonly catalog: TextCatalog;
  private readonly errors: BootstrapTexts;

  public constructor(catalog: TextCatalog, errors: BootstrapTexts) {
    this.catalog = catalog;
    this.errors = errors;
  }

  /**
   * 取某工具的描述文案。
   * @param tool 工具名（`TOOL_NAMES` 的值）。
   * @returns 描述文案。
   * @throws 目录中缺少该工具时（fail-closed，避免空描述静默进 prompt）。
   */
  public description(tool: string): string {
    const descriptions = this.catalog.load('tool-texts', stringTable, () => this.errors.get('toolTexts.shapeMismatch'));
    const text = descriptions[tool];
    if (text === undefined || text.trim() === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, this.errors.get('toolTexts.missingTool', { tool }));
    }
    return text;
  }

  /**
   * 取某工具某参数的 schema 说明。
   * @param tool 工具名。
   * @param path 参数路径（嵌套用 `.` 连接）。
   * @param values `{name}` 占位符变量（如模板里的默认值/上限）。
   * @returns 参数说明。
   * @throws 目录中缺少该条目时（fail-closed）。
   */
  public parameter(tool: string, path: string, values: Record<string, string> = {}): string {
    const params = this.catalog.load('tool-param-texts', stringTable, () => this.errors.get('toolTexts.paramShapeMismatch'));
    const key = `${tool}.${path}`;
    const text = params[key];
    if (text === undefined || text.trim() === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, this.errors.get('toolTexts.missingParam', { key }));
    }
    return TextCatalog.replace(text, values);
  }
}
