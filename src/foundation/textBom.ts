/**
 * UTF-8 BOM 处理（配置读取的**唯一**实现）。
 *
 * 为什么单列：`ConfigFile.readStrict` 与工作区信任闸都要读同一份 JSON；两边各写一份
 * `charCodeAt(0) === 0xfeff` 时，任何一边漏掉都会出现「实际加载了、信任决策却没看见」
 * 的绕过（2026-10-22 评审实测：BOM 项目配置可绕过 restricted）。
 */
export class TextBom {
  /** UTF-8 BOM 字符（`\uFEFF`）。 */
  public static readonly MARK = '\uFEFF';

  /**
   * 剥掉开头的 UTF-8 BOM（`\uFEFF`）。
   * @param text 原始文本。
   * @returns 去掉起始 BOM 的文本（无 BOM 时原样）。
   */
  public static strip(text: string): string {
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  }

  /**
   * 文本是否带起始 UTF-8 BOM。
   * @param text 原始文本。
   * @returns 带 BOM 时为 true。
   */
  public static has(text: string): boolean {
    return text.charCodeAt(0) === 0xfeff;
  }

  /**
   * 给文本加上起始 UTF-8 BOM（已有则原样返回，绝不叠加两个）。
   *
   * 用途：文件工具族**读入剥 BOM、回写保留原 BOM**——剥掉是为了让首个 hunk / 首个
   * 匹配锚点不被不可见的 BOM 挡住（Windows 上极常见的文件形态），回写时按原文件策略补回
   * 才不会在保存后悄悄改掉文件编码形态。
   * @param text 文本。
   * @returns 带一个起始 BOM 的文本。
   */
  public static prepend(text: string): string {
    return TextBom.has(text) ? text : `${TextBom.MARK}${text}`;
  }
}
