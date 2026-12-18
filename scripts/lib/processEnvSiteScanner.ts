/**
 * `process.env` 读取点扫描器（AST，替代文本正则）。
 *
 * 口径：
 *  - `process.env.X` / `process.env['X']` / `process['env'].X` 各计 1 处；
 *  - `import { env } from 'node:process'`（含别名）之后的 `env.X` / `env['X']` 同样计入；
 *  - 注释、字符串字面量里的 `process.env` 不是读取点，AST 天然排除。
 *
 * 统计的是「env 读取表达式」本身，后续成员链不重复计数（`process.env.X.Y` 仍是 1 处）。
 */
import ts from 'typescript-legacy';

/** 识别 `process.env` / `process['env']` 以及 `node:process` 的 `env` 导入读取。 */
export class ProcessEnvSiteScanner {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 统计单个源文件的 env 读取点。
   *
   * @param source 已解析的源文件（注释/字符串已被 AST 区分）。
   * @returns 读取点数量。
   */
  public static count(source: ts.SourceFile): number {
    const importedEnvs = ProcessEnvSiteScanner.importedEnvNames(source);
    let total = 0;
    const visit = (node: ts.Node): void => {
      if (
        ProcessEnvSiteScanner.isProcessEnvAccess(node) ||
        ProcessEnvSiteScanner.isImportedEnvAccess(node, importedEnvs)
      ) {
        total += 1;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return total;
  }

  /**
   * 收集 `import { env [as alias] } from 'node:process'` 的本地名字。
   *
   * @param source 已解析的源文件。
   * @returns 本地 `env` 标识符集合。
   */
  private static importedEnvNames(source: ts.SourceFile): ReadonlySet<string> {
    const names = new Set<string>();
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (!/^(?:node:)?process$/u.test(statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const imported = element.propertyName?.text ?? element.name.text;
        if (imported === 'env') names.add(element.name.text);
      }
    }
    return names;
  }

  /**
   * 判断节点是否是 `process.env` / `process['env']` 读取表达式。
   *
   * @param node 待判定节点。
   * @returns 是 env 读取表达式返回 true。
   */
  private static isProcessEnvAccess(node: ts.Node): boolean {
    if (ts.isPropertyAccessExpression(node)) {
      return (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'process' &&
        node.name.text === 'env'
      );
    }
    if (ts.isElementAccessExpression(node)) {
      return (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'process' &&
        node.argumentExpression !== undefined &&
        ProcessEnvSiteScanner.literalOf(node.argumentExpression) === 'env'
      );
    }
    return false;
  }

  /**
   * 判断节点是否是对 `node:process` 导入的 `env` 的成员读取。
   *
   * @param node 待判定节点。
   * @param importedEnvs 本地 `env` 标识符集合。
   * @returns 是导入 env 的读取返回 true。
   */
  private static isImportedEnvAccess(
    node: ts.Node,
    importedEnvs: ReadonlySet<string>,
  ): boolean {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) {
      return false;
    }
    return ts.isIdentifier(node.expression) && importedEnvs.has(node.expression.text);
  }

  /**
   * 读取字符串/无插值模板字面量的文本。
   *
   * @param node 待判定节点。
   * @returns 字面量文本；不是字面量时返回 undefined。
   */
  private static literalOf(node: ts.Node): string | undefined {
    return ts.isStringLiteralLike(node) ? node.text : undefined;
  }
}
