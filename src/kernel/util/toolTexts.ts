import { builtinDefaults } from './builtinDefaults.ts';
import { Shape } from './shapeGuard/shape.ts';
import { TextCatalog } from './textCatalog.ts';
import { BootstrapTexts } from './bootstrapTexts.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 工具定义文案目录（`defaults/tool-texts.json`：工具名 → 描述）。 */
export class ToolTexts {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  private static data: Readonly<Record<string, string>> | undefined;
  private static params: Readonly<Record<string, string>> | undefined;

  /** 取文案表（首次读盘并校验；缺文件/非字符串表 fail-closed）。 */
  private static load(): Readonly<Record<string, string>> {
    if (ToolTexts.data !== undefined) {
      return ToolTexts.data;
    }
    const raw = builtinDefaults.json('tool-texts');
    if (!Shape.recordOf(Shape.isString)(raw)) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, BootstrapTexts.get('toolTexts.shapeMismatch'));
    }
    ToolTexts.data = raw;
    return raw;
  }

  /**
   * 取某工具的描述文案。
   * @param tool 工具名（`TOOL_NAMES` 的值）。
   * @returns 描述文案。
   * @throws 目录中缺少该工具时（fail-closed，避免空描述静默进 prompt）。
   */
  public static description(tool: string): string {
    const text = ToolTexts.load()[tool];
    if (text === undefined || text.trim() === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, BootstrapTexts.get('toolTexts.missingTool', { tool }));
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
  public static parameter(tool: string, path: string, values: Record<string, string> = {}): string {
    ToolTexts.params ??= ToolTexts.loadParams();
    const key = `${tool}.${path}`;
    const text = ToolTexts.params[key];
    if (text === undefined || text.trim() === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, BootstrapTexts.get('toolTexts.missingParam', { key }));
    }
    return TextCatalog.replace(text, values);
  }

  /** 读取参数文案表（首次读盘并校验）。 */
  private static loadParams(): Readonly<Record<string, string>> {
    const raw = builtinDefaults.json('tool-param-texts');
    if (!Shape.recordOf(Shape.isString)(raw)) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, BootstrapTexts.get('toolTexts.paramShapeMismatch'));
    }
    return raw;
  }
}
