import { BOOLEAN_FIELDS, ENUM_VALUES, STRING_FIELDS } from "../configFieldSpecs.ts";
import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from '../configSectionGuard.ts';
import { evolutionRlvrSchema } from '../evolutionRlvrSchema.ts';
import { ConfigError } from "../../../contracts/errors/configError.ts";
import { ConfigSliceFieldGuard } from "./configSliceFieldGuard.ts";

/** 必须非空（trim 后）的文本字段：空串在消费点会被解析成目录/空命令，不能按「未配置」放行。 */
const NON_EMPTY_TEXT_FIELDS: ReadonlySet<string> = new Set(['longTermMemoryKeyFile']);

/** 文本字段全集（既有 `STRING_FIELDS` 只查类型；另行叠加非空约束）。 */
const TEXT_FIELDS: ReadonlySet<string> = new Set([...STRING_FIELDS, ...NON_EMPTY_TEXT_FIELDS]);

export class ConfigFieldGuard {
  /** 先校验切片字段与出站策略，再检查其余文件字段。 */
  public static validateFields(cfg: FileConfig): void {
    ConfigFieldGuard.validateEnumFields(cfg);
    ConfigFieldGuard.validateStringFields(cfg);
    ConfigFieldGuard.validateLegacyBooleans(cfg);
  }

  /**
   * 枚举字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 越界/非字符串时抛出。
   */
  public static validateEnumFields(cfg: FileConfig): void {
    // 已迁字段的规则在对应 slice schema，旧手写枚举表不再重复判定。
    ConfigSliceFieldGuard.validate(cfg);
    for (const [field, allowed] of Object.entries(ENUM_VALUES)) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string' || !allowed.includes(value)) {
        throw new ConfigError(
          `"${String(field)}" 取值 "${String(value)}" 非法，允许: ${String(allowed.join(' | '))}`,
        );
      }
    }
  }

  /**
   * 字符串字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 非字符串时抛出。
   */
  public static validateStringFields(cfg: FileConfig): void {
    for (const field of TEXT_FIELDS) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string') {
        throw new ConfigError(
          `"${String(field)}" 应为字符串，收到 ${String(typeof value)}`,
        );
      }
      if (NON_EMPTY_TEXT_FIELDS.has(field) && value.trim() === '') {
        throw new ConfigError(`"${String(field)}" 必须是非空字符串`);
      }
    }
  }

  /**
   * 布尔字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 非布尔时抛出。
   */
  public static validateBooleanFields(cfg: FileConfig): void {
    ConfigSliceFieldGuard.validate(cfg);
    ConfigFieldGuard.validateLegacyBooleans(cfg);
  }

  private static validateLegacyBooleans(cfg: FileConfig): void {
    for (const field of BOOLEAN_FIELDS) {
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'boolean') {
        throw new ConfigError(
          `"${String(field)}" 应为布尔值，收到 ${String(typeof value)}`,
        );
      }
    }
  }

  /** 保留文件配置的校验顺序和首错路径，字段约束与启动切片共用。 */
  public static validateEvolutionRlvr(cfg: FileConfig): void {
    const issue = ConfigSectionGuard.validateSchema('evolutionRlvr', evolutionRlvrSchema, cfg.evolutionRlvr);
    if (issue !== undefined) throw new ConfigError(issue);
  }

  /**
   * 必填文本（非空字符串）。
   * @param value 原始值。
   * @param where 位置描述（错误信息用）。
   * @returns 原文本。
   * @throws ConfigError 非字符串或空串时抛出。
   */
  public static requiredText(value: unknown, where: string): string {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new ConfigError(
        `${String(where)} 必须是非空字符串`,
      );
    }
    return value;
  }

  /**
   * 可选标签数组（字符串数组）。
   * @param value 原始值。
   * @param where 位置描述。
   * @returns 标签数组或 undefined。
   * @throws ConfigError 非字符串数组时抛出。
   */
  public static readTags(value: unknown, where: string): readonly string[] | undefined {
    return ConfigFieldGuard.readTextArray(value, where);
  }

  /**
   * 可选文本数组（字符串数组）。
   * @param value 原始值。
   * @param where 位置描述。
   * @returns 文本数组或 undefined。
   * @throws ConfigError 非字符串数组时抛出。
   */
  public static readTextArray(value: unknown, where: string): readonly string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
      throw new ConfigError(
        `${String(where)} 必须是字符串数组`,
      );
    }
    return value as readonly string[];
  }
}
