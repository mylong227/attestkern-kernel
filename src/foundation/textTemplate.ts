/** 文案占位符替换。缺失的变量保留原文。 */
export class TextTemplate {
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
    return TextTemplate.replace(lines.join('\n'), values);
  }
}
