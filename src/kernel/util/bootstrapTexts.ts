import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** `defaults/bootstrap-texts.json` 的包内路径（src 与 dist 同为三层深，向上三级即包根）。 */
const FILE = fileURLToPath(new URL('../../../defaults/bootstrap-texts.json', import.meta.url));

/**
 * **自举文案**（配置加载器自身的报错文案）。
 *
 * ## 为什么单独一份、且不走 TextCatalog
 *
 * `BuiltinDefaults` / `TextCatalog` / 各文案目录在**配置文件缺失或损坏**时要报错；这条报错不能
 * 反过来依赖 `BuiltinDefaults`（会递归：读不到配置 → 读配置报错 → 读不到配置…）。
 * 因此本类：
 *  - 直接按 `import.meta.url` 相对定位 `defaults/bootstrap-texts.json`，不依赖包根搜索；
 *  - 不做形状 schema（只把字符串值收进表），避免"校验器自己需要校验器"；
 *  - 文件本身读不到时只抛**机器可读**的 `bootstrap-texts unreadable: <path> (<node error>)`，
 *    不再硬编码人话——此时任何翻译都可能掩盖真正的问题。
 *
 * 仅配置加载层使用；业务文案直接写在调用点（TS 模板字面量），不再经通用键目录。
 */
export class BootstrapTexts {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 已加载的扁平文案表。 */
  private static data: Readonly<Record<string, string>> | undefined;

  /**
   * 取一条自举报错文案。
   * @param key 扁平键。
   * @param values `{name}` 占位符变量。
   * @returns 渲染后的文本；缺键时返回键名本身（便于定位，不静默成空串）。
   */
  public static get(key: string, values: Record<string, string> = {}): string {
    const text = BootstrapTexts.load()[key] ?? key;
    return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (match, name: string) =>
      Object.hasOwn(values, name) ? (values[name] ?? match) : match,
    );
  }

  /** 读取并缓存扁平表；文件不可读/坏 JSON 抛机器可读错误。 */
  private static load(): Readonly<Record<string, string>> {
    if (BootstrapTexts.data !== undefined) return BootstrapTexts.data;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(FILE, 'utf8'));
    } catch (error) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `bootstrap-texts unreadable: ${FILE} (${String(error)})`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `bootstrap-texts malformed: ${FILE}`);
    }
    const table: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') table[key] = value;
    }
    BootstrapTexts.data = table;
    return table;
  }
}
