import { ErrorMessage } from '../../util/errorMessage.ts';
import type { InterjectionConfig } from '../../../contracts/ports/config/interjectionConfig.ts';
import { builtinDefaults } from '../../util/builtinDefaults.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/**
 * 插话词表的读取、校验与合并（`defaults/interjection.json` + `omniharness.json` 的 `interjection` 段）。
 *
 * ## 为什么（用户指令：把词表/旋钮从实现里挪出去，全部配置化）
 *
 * `InterjectionClassifier` 此前把打断词、关联词、确认句正则、停用词与三个判定旋钮写死在
 * 类常量里——调一条词、换一个阈值都要改代码重发。现收成一条链：
 * `defaults/interjection.json`（出厂词表）→ `omniharness.json` 的 `interjection` 段（逐键覆盖）
 * → 消费者。**改数据不改代码**。
 *
 * ## fail-closed（词表残缺比启动失败更难查）
 *
 * - 数据文件缺失 / 非对象 / 缺键 / 未知键 / 条目非法 / 正则不可编译 / 数值越界：**构造期抛错**
 *   （随包缺数据必须响，绝不静默退化成空表——空打断词表意味着「算了/停止」全部失效）；
 * - 配置段的合法性由 `config/interjectionConfigValidator` 在加载期经**同一个解析器**校验
 *   （同源校验，不存在「配置层说合法、运行时却抛错」的双口径）。
 *
 * ## 覆盖语义：逐键**替换**，不是合并
 *
 * 写了哪键整体替换哪键（与 `ssrfPolicy` 同一口径）；缺省键回落数据文件出厂值。
 * **显式空数组 = 清空该词表**（显式且危险，不静默：空打断词表等于关掉打断判定）。
 *
 * ## 为什么没有 env 层
 *
 * 词表是**多行文案数据**，环境变量（单行字符串）既装不下也读不了；覆盖入口只有
 * `omniharness.json` 的 `interjection` 段。`ackPattern` 存**正则源串**，编译旗标固定 `i`
 * （中英混排下英文确认词大小写不敏感；旗标是代码口径，不是数据——写进 JSON 会诱导
 * 用户写出 `g` 这类带状态的旗标，`test()` 语义随之漂移）。
 */

/** 七个键的全集（数据文件必须给全；配置段写了集合外的键即拒绝）。 */
const LEXICON_KEYS: ReadonlySet<string> = new Set([
  'interruptMarkers',
  'relatedMarkers',
  'ackPattern',
  'stopTokens',
  'contextMessages',
  'contextChars',
  'overlapRatio',
]);

/** 数值键的合法区间（声明式：键 → 区间 + 是否整数）。 */
const NUMBER_BOUNDS: Readonly<
  Record<string, { readonly min: number; readonly max: number; readonly integer: boolean }>
> = {
  contextMessages: { min: 1, max: 200, integer: true },
  contextChars: { min: 1, max: 1000000, integer: true },
  overlapRatio: { min: 0, max: 1, integer: false },
};

/** 已校验的插话词表（构造期全量校验；字段全部不可变，供判定器直接消费）。 */
export class InterjectionLexicon {
  /** 「停止当前 / 换个任务」词表（命中即判无关，优先级最高；小写子串匹配）。 */
  public readonly interruptMarkers: readonly string[];
  /** 「同一任务」关联词表（命中即判相关；小写子串匹配）。 */
  public readonly relatedMarkers: readonly string[];
  /** 短确认句（整句全匹配；编译固定加 `i` 旗标）。 */
  public readonly ackPattern: RegExp;
  /** 词面重合停用词（中文双字切分与英文词统一剔除）。 */
  public readonly stopTokens: ReadonlySet<string>;
  /** 上下文最多取几条消息。 */
  public readonly contextMessages: number;
  /** 单条消息截断长度。 */
  public readonly contextChars: number;
  /** 词面重合比例阈值（0–1）。 */
  public readonly overlapRatio: number;

  /**
   * @param raw `defaults/interjection.json` 或「出厂词表 + 配置覆盖」合并后的原始记录
   *   （构造期逐键校验，非法即抛错）。
   * @throws Error 非对象 / 缺键 / 未知键 / 词表条目非法 / 正则不可编译 / 数值越界时抛出
   */
  public constructor(raw: unknown) {
    if (!InterjectionLexicon.isRecord(raw)) {
      throw new Error(KernelTexts.get('interjectionLexicon.constructor.error.1', { arg0: String([...LEXICON_KEYS].join(' / ')) }));
    }
    for (const key of Object.keys(raw)) {
      if (!LEXICON_KEYS.has(key)) {
        throw new Error(KernelTexts.get('interjectionLexicon.constructor.error.2', { arg0: String(key), arg1: String([...LEXICON_KEYS].join(' / ')) }));
      }
    }
    for (const key of LEXICON_KEYS) {
      if (raw[key] === undefined) {
        throw new Error(KernelTexts.get('interjectionLexicon.constructor.error.3', { arg0: String(key) }));
      }
    }
    this.interruptMarkers = InterjectionLexicon.parseList(raw['interruptMarkers'], 'interruptMarkers');
    this.relatedMarkers = InterjectionLexicon.parseList(raw['relatedMarkers'], 'relatedMarkers');
    this.stopTokens = new Set<string>(InterjectionLexicon.parseList(raw['stopTokens'], 'stopTokens'));
    this.ackPattern = InterjectionLexicon.parseAckPattern(raw['ackPattern']);
    const numbers = InterjectionLexicon.parseNumbers(raw);
    this.contextMessages = numbers['contextMessages']!;
    this.contextChars = numbers['contextChars']!;
    this.overlapRatio = numbers['overlapRatio']!;
  }

  /**
   * 解析**生效**词表：配置覆盖（逐键替换）> 数据文件出厂值。
   * @param config `omniharness.json` 的 `interjection` 段（缺省 = 未配置，纯出厂词表）。
   * @returns 全七键就绪的词表。
   * @throws Error 配置段非法时抛出（消息点名 `interjection.<key>`，与出厂档同一口径）
   */
  public static resolve(config?: InterjectionConfig): InterjectionLexicon {
    const builtin = InterjectionLexicon.builtinDefaults();
    if (config === undefined) {
      return new InterjectionLexicon(builtin);
    }
    if (!InterjectionLexicon.isRecord(config)) {
      throw new Error(KernelTexts.get('interjectionLexicon.resolve.error.1'));
    }
    const merged: Record<string, unknown> = { ...builtin };
    for (const key of Object.keys(config)) {
      if (!LEXICON_KEYS.has(key)) {
        throw new Error(KernelTexts.get('interjectionLexicon.resolve.error.2', { arg0: String(key), arg1: String([...LEXICON_KEYS].join(' / ')) }));
      }
      // 显式 undefined = 未配置（与校验器口径一致），回落出厂值而非当作「清空」。
      const value = config[key];
      if (value === undefined) continue;
      merged[key] = value;
    }
    return new InterjectionLexicon(merged);
  }

  /**
   * `defaults/interjection.json` 的原始内容（模块加载期读出；缺失/残缺由 constructor 当场抛错）。
   * @returns 出厂数据（未知形状会在 {@link InterjectionLexicon.resolve} 内被拒绝）。
   */
  private static builtinDefaults(): Record<string, unknown> {
    return builtinDefaults.json('interjection') as Record<string, unknown>;
  }

  /**
   * 解析词表类键：字符串数组，元素非空且不重复。
   * @param raw 原始值。
   * @param key 键名（报错定位）。
   * @returns 冻结后的只读数组（重复与空串一律抛错，不做静默去重/清洗）。
   * @throws Error 非数组 / 条目非字符串 / 空串 / 重复时抛出
   */
  private static parseList(raw: unknown, key: string): readonly string[] {
    if (!Array.isArray(raw)) {
      throw new Error(KernelTexts.get('interjectionLexicon.parseList.error.1', { arg0: String(key), arg1: String(JSON.stringify(raw)) }));
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new Error(
          KernelTexts.get('interjectionLexicon.parseList.error.2', { arg0: String(key), arg1: String(JSON.stringify(item)) }),
        );
      }
      if (seen.has(item)) {
        throw new Error(KernelTexts.get('interjectionLexicon.parseList.error.3', { arg0: String(key), arg1: String(item) }));
      }
      seen.add(item);
      out.push(item);
    }
    return Object.freeze(out);
  }

  /**
   * 解析确认句正则源串（编译固定加 `i` 旗标，见类头注释）。
   * @param raw 原始值。
   * @returns 编译后的正则（非全局，`test()` 无状态，可安全复用）。
   * @throws Error 非字符串 / 空串 / 不可编译时抛出
   */
  private static parseAckPattern(raw: unknown): RegExp {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(KernelTexts.get('interjectionLexicon.parseAckPattern.error.1'));
    }
    try {
      return new RegExp(raw, 'i');
    } catch (error) {
      const reason = ErrorMessage.of(error);
      throw new Error(KernelTexts.get('interjectionLexicon.parseAckPattern.error.2', { arg0: String(reason) }));
    }
  }

  /**
   * 解析数值键（区间声明见 {@link NUMBER_BOUNDS}）。
   * @param raw 原始记录。
   * @returns 键 → 生效数值。
   * @throws Error 非数字 / 非整数（整数键）/ 越界时抛出
   */
  private static parseNumbers(raw: Record<string, unknown>): Readonly<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [key, bounds] of Object.entries(NUMBER_BOUNDS)) {
      const value = raw[key];
      if (typeof value !== 'number' || Number.isNaN(value)) {
        throw new Error(KernelTexts.get('interjectionLexicon.parseNumbers.error.1', { arg0: String(key), arg1: String(JSON.stringify(value)) }));
      }
      if (bounds.integer && !Number.isInteger(value)) {
        throw new Error(KernelTexts.get('interjectionLexicon.parseNumbers.error.2', { arg0: String(key), arg1: String(value) }));
      }
      if (value < bounds.min || value > bounds.max) {
        throw new Error(
          KernelTexts.get('interjectionLexicon.parseNumbers.error.3', { arg0: String(key), arg1: String(bounds.min), arg2: String(bounds.max), arg3: String(value) }),
        );
      }
      out[key] = value;
    }
    return out;
  }

  /**
   * 是否普通对象（排除数组 / null）。
   * @param value 待判值。
   * @returns 是普通对象时 true。
   */
  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

/**
 * 出厂词表（组合根单例）：模块加载期读数据并校验，缺文件 / 残缺即当场抛错
 * （fail-closed——空打断词表意味着「算了/停止」全部失效，绝不静默退化）。
 */
export const defaultInterjectionLexicon = new InterjectionLexicon(
  builtinDefaults.json('interjection'),
);
