import { Shape } from './shapeGuard/shape.ts';
import { TextCatalog } from './textCatalog.ts';
import { BootstrapTexts } from './bootstrapTexts.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 工具**结果/交互**文案目录（`defaults/tool-result-texts.json`）。
 *
 * 键形态：`<tool>.<key>`（扁平，便于逐条增补；工具名与 `TOOL_NAMES` 对齐）。
 * 收录会被模型读到或展示给用户的工具文案：成功回执、交互提示、可直接行动的失败说明。
 *
 * 与 `ToolTexts` 的分工：`ToolTexts` 管**工具定义**（description / 参数 schema），本类管
 * **工具执行期的固定文案**。两者都按工具名索引，但生命周期不同（定义在构造期进 prompt，
 * 结果在每次调用后回灌），分开后改一处不会误伤另一处。
 *
 * 不收录：机器码（`ToolErrorCode`）、拼进诊断的动态细节（路径/行号/原始异常）——那些随
 * 检测点保留（分层裁决记录入 CHANGELOG 2026-11-08 条目，审计底稿已归档）。
 */
export class ToolResultTexts {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 已校验文案表（进程内只读一次）。 */
  private static data: Readonly<Record<string, string>> | undefined;

  /**
   * 取一条工具文案。
   *
   * @param tool 工具名（`TOOL_NAMES` 的值）。
   * @param key 文案键（不含工具前缀）。
   * @param values `{name}` 占位符变量。
   * @returns 渲染后的文案。
   * @throws 缺条目/空串时抛出（fail-closed，避免空提示静默进对话）。
   */
  public static get(tool: string, key: string, values: Record<string, string> = {}): string {
    const text = ToolResultTexts.load()[`${tool}.${key}`];
    if (text === undefined || text.trim() === '') {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        BootstrapTexts.get('toolResultTexts.missingKey', { key: `${tool}.${key}` }),
      );
    }
    return TextCatalog.replace(text, values);
  }

  /** 读取并校验整表（形状：`tool.key` → 字符串）。 */
  private static load(): Readonly<Record<string, string>> {
    if (ToolResultTexts.data !== undefined) {
      return ToolResultTexts.data;
    }
    const raw = TextCatalog.load(
      'tool-result-texts',
      Shape.recordOf(Shape.isString),
      BootstrapTexts.get('toolResultTexts.shapeHint'),
    );
    ToolResultTexts.data = raw;
    return raw;
  }
}
