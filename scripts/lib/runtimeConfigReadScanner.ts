/**
 * `runtime.config.*` 直读扫描器（AST，替代以 `.runtime.config.` 为锚点的文本正则）。
 *
 * 以标识符 `runtime` 为根，覆盖旧正则漏掉的裸根形态：
 *  - `runtime.config.alpha` / `runtime?.config?.alpha`；
 *  - `(runtime).config.alpha` / `runtime!.config.alpha` / `runtime['config'].alpha`；
 *  - `const { config } = runtime`（解构同样是一次直读）。
 *
 * `this.runtime.config.*` / `options.runtime.config.*` 的根不是标识符 `runtime`，不计入。
 * 每处 `runtime.config` 读取计 1 次，后续成员链不重复计数。
 */
import ts from 'typescript-legacy';

/** 识别以标识符 `runtime` 为根的 `config` 读取。 */
export class RuntimeConfigReadScanner {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 统计单个源文件的 `runtime.config` 直读点。
   *
   * @param source 已解析的源文件。
   * @returns 直读点数量。
   */
  public static count(source: ts.SourceFile): number {
    let total = 0;
    const visit = (node: ts.Node): void => {
      // 分区工厂的实参是整个 config 的**合法入口**：不进入其子树统计。
      if (ts.isCallExpression(node) && RuntimeConfigReadScanner.isPartitionCall(node)) return;
      if (RuntimeConfigReadScanner.isConfigAccess(node)) total += 1;
      if (ts.isVariableDeclaration(node)) total += RuntimeConfigReadScanner.destructuredCount(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    return total;
  }

  /**
   * 判断节点是否是 `runtime.config` 成员读取（属性访问或字符串下标）。
   *
   * @param node 待判定节点。
   * @returns 是 `runtime.config` 读取返回 true。
   */
  private static isConfigAccess(node: ts.Node): boolean {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
    if (!RuntimeConfigReadScanner.isRuntimeRoot(node.expression)) return false;
    return RuntimeConfigReadScanner.propertyOf(node) === 'config';
  }

  /**
   * 统计一个变量声明里的 `const { config } = runtime` 解构。
   *
   * @param declaration 变量声明节点。
   * @returns 解构出的 `config` 数量（通常 0 或 1）。
   */
  private static destructuredCount(declaration: ts.VariableDeclaration): number {
    if (!ts.isObjectBindingPattern(declaration.name)) return 0;
    const initializer = declaration.initializer;
    if (initializer === undefined || !RuntimeConfigReadScanner.isRuntimeRoot(initializer)) return 0;
    let total = 0;
    for (const element of declaration.name.elements) {
      if (ts.isOmittedExpression(element)) continue;
      const property = element.propertyName ?? element.name;
      if (ts.isIdentifier(property) && property.text === 'config') total += 1;
    }
    return total;
  }

  /**
   * 是否是分区工厂调用（`ConfigSections.view(...)` / `ConfigSections.of(...)`）。
   *
   * 直读指标约束的是「绕过分区视图直接读字段」；把整个 config 交给分区工厂是**合法入口**，
   * 其参数子树不应计为直读点。
   *
   * @param node 调用表达式。
   * @returns 是 ConfigSections.view/of 调用时为 true。
   */
  private static isPartitionCall(node: ts.CallExpression): boolean {
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    return callee.expression.text === 'ConfigSections' && (callee.name.text === 'view' || callee.name.text === 'of');
  }

  /**
   * 判断表达式（去掉括号/非空断言/类型断言后）是否是标识符 `runtime`。
   *
   * @param expression 待判定表达式。
   * @returns 根标识符是 `runtime` 返回 true。
   */
  private static isRuntimeRoot(expression: ts.Expression): boolean {
    let current: ts.Expression = expression;
    while (true) {
      if (
        ts.isParenthesizedExpression(current) ||
        ts.isNonNullExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isTypeAssertionExpression(current) ||
        ts.isSatisfiesExpression(current)
      ) {
        current = current.expression;
        continue;
      }
      return ts.isIdentifier(current) && current.text === 'runtime';
    }
  }

  /**
   * 读取成员名（属性访问的 name / 字符串下标的字面量）。
   *
   * @param node 属性访问或下标访问节点。
   * @returns 成员名；无法静态确定时返回 undefined。
   */
  private static propertyOf(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | undefined {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    const argument = node.argumentExpression;
    return ts.isStringLiteralLike(argument) ? argument.text : undefined;
  }
}
