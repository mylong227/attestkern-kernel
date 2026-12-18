/**
 * 裸 `throw new Error(...)` 扫描器（AST，替代按行匹配的文本正则）。
 *
 * 只认 `ThrowStatement` + `NewExpression` 且 callee 为标识符 `Error`：
 * `new AttestError(...)` / `new TypeError(...)` 不计入；换行书写由 AST 自然覆盖。
 * 注释与字符串里的 `throw new Error(` 不是抛出点。
 */
import ts from 'typescript-legacy';

/** 识别未带机读错误码的裸 `throw new Error(...)`。 */
export class BareThrowScanner {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 统计单个源文件的裸 `throw new Error(...)`。
   *
   * @param source 已解析的源文件。
   * @returns 抛出点数量。
   */
  public static count(source: ts.SourceFile): number {
    let total = 0;
    const visit = (node: ts.Node): void => {
      if (BareThrowScanner.isBareErrorThrow(node)) total += 1;
      ts.forEachChild(node, visit);
    };
    visit(source);
    return total;
  }

  /**
   * 判断节点是否是 `throw new Error(...)`。
   *
   * @param node 待判定节点。
   * @returns 是裸 Error 抛出返回 true。
   */
  private static isBareErrorThrow(node: ts.Node): boolean {
    if (!ts.isThrowStatement(node)) return false;
    const expression = node.expression;
    if (!ts.isNewExpression(expression)) return false;
    return ts.isIdentifier(expression.expression) && expression.expression.text === 'Error';
  }
}
