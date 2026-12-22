/**
 * 声明式文案目录（`defaults/*.json`）的统一加载与模板渲染。
 *
 * ## 为什么需要
 *
 * 本仓已有 `HarnessTexts`（模型可见提示）、`ToolTexts`（工具描述）与 `ToolResultTexts`
 * 等目录，但它们各自实现「读 JSON → 形状校验 → `{name}` 替换 → 逐行 join」。同类逻辑出现
 * 第二份就是收敛信号（`AGENTS.md` 设计第 5 条）：本类把**加载/校验/渲染**收成一份，
 * 各域只负责声明自己的 `Shape` 与键类型。
 *
 * ## 失败语义（fail-closed）
 *
 * 文件缺失、不可解析、形状不符一律抛错——文案表是提示词与报告的一部分，静默退化成空串会让
 * 「提示看着还在、实际已经空了」，正是本仓禁止的假绿。
 */
import { builtinDefaults } from './builtinDefaults.ts';
import { bootstrapTexts } from './bootstrapTexts.ts';
import type { ShapeCheck } from './shapeGuard/shapeCheck.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 同一来源的校验结果由目录实例持有。模板替换和渲染不依赖目录。 */
export class TextCatalog {
  private readonly validated = new Map<string, { readonly shape: ShapeCheck<unknown>; readonly value: unknown }>();
  private readonly source: Pick<typeof builtinDefaults, 'json'>;

  public constructor(source: Pick<typeof builtinDefaults, 'json'>) {
    this.source = source;
  }

  /**
   * 读取并校验一个文案目录（同名同形状在同一目录中只校验一次）。
   *
   * @param name `defaults/<name>.json` 的数据名（不含扩展名）。
   * @param shape 声明式形状（缺键/错型即拒绝）。
   * @param hint 形状不符时的补充说明（例如该文件应包含哪些段）。
   * @returns 已收窄的文案数据。
   * @throws 文件缺失/不可读/非 JSON/形状不符时抛出（fail-closed）。
   */
  public load<D>(name: string, shape: ShapeCheck<D>, hint: string | (() => string) = ''): D {
    const hit = this.validated.get(name);
    if (hit?.shape === shape) {
      return hit.value as D;
    }
    const raw = this.source.json(name);
    if (!shape(raw)) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR,
        typeof hint === 'function' ? hint() : bootstrapTexts.get('textCatalog.shapeMismatch', { name, hint }),
      );
    }
    this.validated.set(name, { shape, value: raw });
    return raw;
  }

  /**
   * 替换 `{name}` 占位符（未提供的变量原样保留，便于测试发现漏传）。
   *
   * @param text 模板文本。
   * @param values 变量表。
   * @returns 替换后的文本。
   */
  public static replace(text: string, values: Readonly<Record<string, string>>): string {
    return text.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (match, name: string) =>
      Object.hasOwn(values, name) ? (values[name] ?? match) : match,
    );
  }

  /**
   * 逐行拼接并替换模板变量（多行文案在 JSON 里按行存储，便于逐句 diff）。
   *
   * @param lines 行数组。
   * @param values 变量表。
   * @returns 以 `\n` 连接后的文本。
   */
  public static render(lines: readonly string[], values: Readonly<Record<string, string>>): string {
    return TextCatalog.replace(lines.join('\n'), values);
  }
}

export const textCatalog = new TextCatalog(builtinDefaults);
