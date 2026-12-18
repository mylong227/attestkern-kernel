/**
 * 「读源码文本作断言」的测试扫描器（AST）。
 *
 * 判据：`tests/**\/*.test.ts` 里出现 fs 读取调用（`readFileSync` / `readFile` / 别名 /
 * 命名空间导入），且实参路径由字符串字面量、模板串、`join(...)`、`resolve(...)` 组合而成、
 * 指向 `src/` 或 `scripts/`。
 *
 * 必须覆盖 `readFileSync(join(process.cwd(), 'src', 'index.ts'))` 这类分片拼接——
 * 旧实现逐个字符串参数匹配 `src/`，分片后每个参数都不含 `src/`，因此永远抓不到。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-legacy';
import { SourceFileCache } from './sourceFileCache.ts';
import { SourceGraph } from './sourceGraph.ts';

/** 识别 tests 中对源码树的 fs 读取。 */
export class SourceTextTestScanner {
  /** fs 模块（含 promises 与 node: 前缀）。 */
  private static readonly FS_MODULE = /^(?:node:)?fs(?:\/promises)?$/u;

  /** 默认读取函数名（fs 的同步/异步读取与工作区 `readText`）。 */
  private static readonly READERS: readonly string[] = ['readFile', 'readFileSync', 'readText'];

  /** 路径片段判定：命中 `src/` 或 `scripts/` 目录段。 */
  private static readonly IMPLEMENTATION_PATH = /(?:^|\/)(?:src|scripts)\//u;

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 统计读源码文本的测试文件数。
   *
   * @param root 仓库根。
   * @returns 命中的 `.test.ts` 文件数。
   */
  public static count(root: string): number {
    return SourceGraph.walkSources(resolve(root, 'tests'), {
      extensions: ['.test.ts'],
      skipDeclarationFiles: true,
    }).filter((file) => SourceTextTestScanner.readsImplementation(file)).length;
  }

  /**
   * 判断一个测试文件是否读取了 `src/` 或 `scripts/` 下的文件。
   *
   * @param file 测试文件绝对路径。
   * @returns 命中返回 true。
   */
  private static readsImplementation(file: string): boolean {
    const source = SourceFileCache.parse(file, readFileSync(file, 'utf8'), true);
    const readers = SourceTextTestScanner.readersOf(source);
    let found = false;
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        node.arguments.length > 0 &&
        SourceTextTestScanner.isReaderCall(node, readers)
      ) {
        const argument = node.arguments[0];
        found ||= argument !== undefined && SourceTextTestScanner.pointsToImplementation(argument);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  }

  /**
   * 收集 fs 读取函数名（含 `import { readFile as slurp }` 别名）。
   *
   * @param source 已解析的测试文件。
   * @returns 读取函数名集合。
   */
  private static readersOf(source: ts.SourceFile): ReadonlySet<string> {
    const readers = new Set<string>(SourceTextTestScanner.READERS);
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      if (!SourceTextTestScanner.FS_MODULE.test(statement.moduleSpecifier.text)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
      for (const element of bindings.elements) {
        const imported = element.propertyName?.text ?? element.name.text;
        if (SourceTextTestScanner.READERS.includes(imported)) readers.add(element.name.text);
      }
    }
    return readers;
  }

  /**
   * 判断调用是否是读取函数（含命名空间/属性访问与字符串下标）。
   *
   * @param call 调用表达式。
   * @param readers 读取函数名集合。
   * @returns 是读取调用返回 true。
   */
  private static isReaderCall(call: ts.CallExpression, readers: ReadonlySet<string>): boolean {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return readers.has(callee.text);
    if (ts.isPropertyAccessExpression(callee)) return readers.has(callee.name.text);
    if (ts.isElementAccessExpression(callee)) {
      const argument = callee.argumentExpression;
      return ts.isStringLiteralLike(argument) && readers.has(argument.text);
    }
    return false;
  }

  /**
   * 判断实参表达式是否指向 `src/` 或 `scripts/`。
   *
   * @param node 实参表达式。
   * @returns 指向实现目录返回 true。
   */
  private static pointsToImplementation(node: ts.Expression): boolean {
    const path = SourceTextTestScanner.traceOf(node, new Set<ts.Node>());
    return SourceTextTestScanner.IMPLEMENTATION_PATH.test(path);
  }

  /**
   * 把路径表达式还原成可判定的路径文本（未知片段按空串处理）。
   *
   * 覆盖：字符串/无插值模板、模板插值、`join(...)`/`resolve(...)`、`+` 拼接、
   * `process.cwd()`、`fileURLToPath(new URL(...))`、括号/断言，以及标识符初始化式回溯。
   *
   * @param node 表达式节点。
   * @param seen 已访问节点（防自引用死循环）。
   * @returns 归一化后的路径文本。
   */
  private static traceOf(node: ts.Node, seen: Set<ts.Node>): string {
    if (seen.has(node)) return '';
    seen.add(node);
    const text = SourceTextTestScanner.traceNodeOf(node, seen);
    seen.delete(node);
    return text;
  }

  /**
   * `traceOf` 的去环主体：当前节点已入栈，只负责按节点形态拼接路径。
   *
   * @param node 表达式节点。
   * @param seen 当前递归栈。
   * @returns 归一化后的路径文本。
   */
  private static traceNodeOf(node: ts.Node, seen: Set<ts.Node>): string {
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isParenthesizedExpression(node)) return SourceTextTestScanner.traceOf(node.expression, seen);
    if (ts.isNonNullExpression(node)) return SourceTextTestScanner.traceOf(node.expression, seen);
    if (ts.isAsExpression(node)) return SourceTextTestScanner.traceOf(node.expression, seen);
    if (ts.isTypeAssertionExpression(node)) return SourceTextTestScanner.traceOf(node.expression, seen);
    if (ts.isSatisfiesExpression(node)) return SourceTextTestScanner.traceOf(node.expression, seen);
    if (ts.isTemplateExpression(node)) return SourceTextTestScanner.templateOf(node, seen);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return SourceTextTestScanner.traceOf(node.left, seen) + SourceTextTestScanner.traceOf(node.right, seen);
    }
    if (ts.isCallExpression(node)) return SourceTextTestScanner.callTraceOf(node, seen);
    if (ts.isNewExpression(node)) return SourceTextTestScanner.newTraceOf(node, seen);
    if (ts.isIdentifier(node)) {
      const initializer = SourceTextTestScanner.initializerOf(node);
      return initializer === undefined ? '' : SourceTextTestScanner.traceOf(initializer, seen);
    }
    return '';
  }

  /**
   * 还原模板串：字面片段 + 插值表达式的可判定片段。
   *
   * @param node 模板表达式。
   * @param seen 已访问节点。
   * @returns 拼接后的路径文本。
   */
  private static templateOf(node: ts.TemplateExpression, seen: Set<ts.Node>): string {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      text += SourceTextTestScanner.traceOf(span.expression, seen) + span.literal.text;
    }
    return text;
  }

  /**
   * 还原调用表达式：`join`/`resolve` 拼接参数，`cwd` 视作根，`fileURLToPath` 透传参数。
   *
   * @param node 调用表达式。
   * @param seen 已访问节点。
   * @returns 路径文本；无法判定时为空串。
   */
  private static callTraceOf(node: ts.CallExpression, seen: Set<ts.Node>): string {
    const name = SourceTextTestScanner.calleeNameOf(node.expression);
    if (name === 'join' || name === 'resolve') {
      return node.arguments.map((argument) => SourceTextTestScanner.traceOf(argument, seen)).join('/');
    }
    if (name === 'cwd') return '';
    if (name === 'fileURLToPath') {
      const argument = node.arguments[0];
      return argument === undefined ? '' : SourceTextTestScanner.traceOf(argument, seen);
    }
    return '';
  }

  /**
   * 还原 `new URL('...')` 的第一个参数（`fileURLToPath(new URL('../src/x.ts', ...))` 形态）。
   *
   * @param node new 表达式。
   * @param seen 已访问节点。
   * @returns 路径文本；非 URL 构造时为空串。
   */
  private static newTraceOf(node: ts.NewExpression, seen: Set<ts.Node>): string {
    if (!ts.isIdentifier(node.expression) || node.expression.text !== 'URL') return '';
    const argument = node.arguments?.[0];
    return argument === undefined ? '' : SourceTextTestScanner.traceOf(argument, seen);
  }

  /**
   * 读取 callee 的最终方法名。
   *
   * @param expression callee 表达式。
   * @returns 方法名；无法静态确定时返回 undefined。
   */
  private static calleeNameOf(expression: ts.Expression): string | undefined {
    if (ts.isIdentifier(expression)) return expression.text;
    if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
    return undefined;
  }

  /**
   * 在当前作用域链上回溯标识符的变量初始化式。
   *
   * @param identifier 标识符。
   * @returns 初始化表达式；找不到或参数同名时返回 undefined。
   */
  private static initializerOf(identifier: ts.Identifier): ts.Expression | undefined {
    for (let scope: ts.Node | undefined = identifier.parent; scope !== undefined; scope = scope.parent) {
      if (
        ts.isFunctionLike(scope) &&
        scope.parameters.some(
          (parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === identifier.text,
        )
      ) {
        return undefined;
      }
      if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        const declaration = statement.declarationList.declarations.find(
          (entry) => ts.isIdentifier(entry.name) && entry.name.text === identifier.text,
        );
        if (declaration !== undefined) return declaration.initializer;
      }
    }
    return undefined;
  }
}
