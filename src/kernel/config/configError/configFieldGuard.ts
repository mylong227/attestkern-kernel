import { BOOLEAN_FIELDS, ENUM_VALUES, NUMBER_FIELDS, STRING_FIELDS, ZERO_ALLOWED_FIELDS, NETWORK_EGRESS_SHAPE } from "../configFieldSpecs.ts";
import type { FileConfig } from "../configFile.ts";
import { Shape } from "../../util/shapeGuard/shape.ts";
import type { ShapeCheck } from "../../util/shapeGuard/shapeCheck.ts";
import { ConfigError } from "./configError.ts";
import { ConfigSliceFieldGuard, SLICE_OWNED_FILE_KEYS } from "./configSliceFieldGuard.ts";

/** 必须非空（trim 后）的文本字段：空串在消费点会被解析成目录/空命令，不能按「未配置」放行。 */
const NON_EMPTY_TEXT_FIELDS: ReadonlySet<string> = new Set(['longTermMemoryKeyFile']);

/** 文本字段全集（既有 `STRING_FIELDS` 只查类型；另行叠加非空约束）。 */
const TEXT_FIELDS: ReadonlySet<string> = new Set([...STRING_FIELDS, ...NON_EMPTY_TEXT_FIELDS]);

/** 正整数（候选/采样/精英上限的预算语义）。 */
const isPositiveInteger: ShapeCheck<number> = (value): value is number => Shape.isInteger(value) && value >= 1;

/** 非负有限数（奖励/增益阈值；0 有明确语义，不能按「必须为正」一刀切）。 */
const isNonNegativeNumber: ShapeCheck<number> = (value): value is number => Shape.isNumber(value) && value >= 0;

/** `evolutionRlvr` 单字段规则：检查器 + 失败时的人话期望（键 = `EvolutionRlvrConfig` 字段全集）。 */
const EVOLUTION_RLVR_FIELDS: Readonly<
  Record<string, { readonly check: ShapeCheck<unknown>; readonly expectation: string }>
> = {
  enabled: { check: Shape.optional(Shape.isBoolean), expectation: '必须是布尔值' },
  maxCandidates: { check: Shape.optional(isPositiveInteger), expectation: '必须是正整数' },
  samplesPerPrompt: { check: Shape.optional(isPositiveInteger), expectation: '必须是正整数' },
  minReward: { check: Shape.optional(isNonNegativeNumber), expectation: '必须是非负数值' },
  verifyCommand: { check: Shape.optional(Shape.matching(/\S/u)), expectation: '必须是非空字符串' },
  verifyCodeFileExtension: { check: Shape.optional(Shape.matching(/\S/u)), expectation: '必须是非空字符串' },
  minGain: { check: Shape.optional(isNonNegativeNumber), expectation: '必须是非负数值' },
  autoRun: { check: Shape.optional(Shape.isBoolean), expectation: '必须是布尔值' },
  kernel: { check: Shape.optional(Shape.isBoolean), expectation: '必须是布尔值' },
  ledgerDir: { check: Shape.optional(Shape.matching(/\S/u)), expectation: '必须是非空字符串' },
  archiveMaxPerBucket: { check: Shape.optional(isPositiveInteger), expectation: '必须是正整数' },
};

export class ConfigFieldGuard {
  /**
   * 枚举字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 越界/非字符串时抛出。
   */
  public static validateEnumFields(cfg: FileConfig): void {
    const egress = cfg.ssrfPolicy?.networkEgress;
    if (egress !== undefined && (!NETWORK_EGRESS_SHAPE(egress) || (egress.mode === 'proxy' && (!Number.isInteger(egress.proxyPort) || (egress.proxyPort ?? 0) < 1 || (egress.proxyPort ?? 0) > 65535)))) {
      throw new ConfigError('networkEgress 形状非法或 proxy 缺有效端口');
    }
    // 已迁字段的规则在对应 slice schema，旧手写枚举表不再重复判定。
    ConfigSliceFieldGuard.validate(cfg);
    for (const [field, allowed] of Object.entries(ENUM_VALUES)) {
      if (SLICE_OWNED_FILE_KEYS.has(field)) {
        continue;
      }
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
   * 数字字段校验（个别字段允许 0）。
   * @param cfg 文件配置。
   * @throws ConfigError 非有限数/越界时抛出。
   */
  public static validateNumberFields(cfg: FileConfig): void {
    // 已迁字段的范围/跨字段规则在 slice schema；此处委托后跳过旧清单里的同名键。
    // 与枚举守卫里的调用幂等（两者都可被单独调用，故各自保证覆盖）。
    ConfigSliceFieldGuard.validate(cfg);
    for (const field of NUMBER_FIELDS) {
      if (SLICE_OWNED_FILE_KEYS.has(field)) {
        continue;
      }
      const value = (cfg as Record<string, unknown>)[field];
      if (value === undefined) {
        continue;
      }
      // 个别字段 0 是**合法语义**（maxSteps：0 = 不限步数），不能按「必须为正数」一刀切。
      const allowZero = ZERO_ALLOWED_FIELDS.has(field);
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (allowZero ? value < 0 : value <= 0)
      ) {
        throw new ConfigError(
          `"${String(field)}" 应为${String(
              allowZero
                ? `非负数（0 = 不限）`
                : `正数`,
            )}，收到 ${String(value)}`,
        );
      }
    }
  }

  /**
   * 布尔字段校验。
   * @param cfg 文件配置。
   * @throws ConfigError 非布尔时抛出。
   */
  public static validateBooleanFields(cfg: FileConfig): void {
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

  /**
   * `evolutionRlvr` 段校验（U4 RLVR / GEE Kernel 七环的声明式入口）。
   *
   * 此前该键**任意类型都通过**（数组、字符串、乃至 `{ enabled: 'yes' }`），而消费点
   * `Runtime.evolutionOf` 按 `enabled === true` 判断、再把数值字段原样透传给控制器：
   * 类型写错时进化闭环静默不启用，或拿到非法预算——同「配了但从不生效」形态。
   *
   * 规则表键 = `EvolutionRlvrConfig` 字段全集（未知键 fail-closed）；「形状」只做类型/区间，
   * 不做业务收敛（默认值仍由控制器决定）。
   *
   * @param cfg 已归一化的配置。
   * @throws ConfigError 段非对象 / 未知键 / 字段类型或区间不合法时。
   */
  public static validateEvolutionRlvr(cfg: FileConfig): void {
    const section = (cfg as Record<string, unknown>).evolutionRlvr;
    if (section === undefined) {
      return;
    }
    if (!Shape.isObject(section)) {
      throw new ConfigError('evolutionRlvr 应为对象');
    }
    for (const key of Object.keys(section)) {
      if (!Object.hasOwn(EVOLUTION_RLVR_FIELDS, key)) {
        throw new ConfigError(
          `evolutionRlvr 含未知配置项 "${key}"（允许：${Object.keys(EVOLUTION_RLVR_FIELDS).join(' / ')}）`,
        );
      }
    }
    for (const [field, rule] of Object.entries(EVOLUTION_RLVR_FIELDS)) {
      if (!rule.check(section[field])) {
        throw new ConfigError(`evolutionRlvr.${field} ${rule.expectation}`);
      }
    }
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
