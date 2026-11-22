/**
 * 风格门禁：把仓库宪法里两条**可机检**的铁律变成红灯。
 *
 *  1. 全仓禁 `function` 关键字（`src/**\/*.ts`、`tests/**\/*.ts`、`scripts/**\/*.mjs`、
 *     `examples/**\/*.mjs`）——领域逻辑收进类方法，一次性闭包用 `const` 箭头
 *     （AGENTS.md §11；测试夹具同样受约束，只是 `scripts/eval/**` 的评测 fixture 例外）；
 *  2. `src/**\/*.ts` 禁 `console.log(`——内核日志必须走注入的 `RuntimeTelemetry` 端口，
 *     直接写 stdout 会污染宿主进程（也绕开可审计性）。examples 是演示脚本，允许打印。
 *
 * 扫描口径（2026-11-11 复核重写）：**用 TypeScript 自身 AST 判定**，不再用正则。
 * 旧实现靠「先剥注释再跑正则」，会漏判也会误判：
 *
 *  - 误判：`const a = 1; // function fake() {}`（行尾注释）与 `'function x() {}'`
 *    （字符串字面量）都会被当成声明——`tests/` 里满是 `function` 夹具字符串，
 *    所以旧门禁根本不敢扩到全仓；
 *  - 漏判：`function` 表达式 `const f = function () {}` 同样违反「禁 function 关键字」，
 *    旧正则只认带名字的声明。
 *
 * AST 口径天然区分注释/字符串/正则字面量，并同时覆盖声明与表达式（两类给不同规则名）。
 * 注释剥离仍由 `CommentStripper` 提供（文案扫描用例复用它，单一实现）。
 *
 * 用法：`npm run style:check`（并入 `npm run verify`）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { CommentStripper } from './lib/commentStripper.ts';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 函数声明规则名（判据字符串，测试/文档按此断言）。 */
const FUNCTION_DECLARATION_RULE = 'function 声明';

/** 函数表达式规则名（`const f = function () {}`）。 */
const FUNCTION_EXPRESSION_RULE = 'function 表达式';

/** 内核源码里禁止的 stdout 直写。 */
const CONSOLE_LOG_RULE = 'console.log';

export class StyleCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('StyleCheck 是纯静态类，禁止实例化');
  }

  /**
   * 去掉注释但保持行号（块注释/行注释的每个非换行字符变成空格；字符串内容保留）。
   *
   * @param {string} text 源码文本。
   * @returns {string} 等长（换行位置不变）的无注释文本。
   */
  static stripComments(text) {
    return CommentStripper.strip(text);
  }

  /**
   * 扫描一段文本。
   *
   * @param {string} text 源码文本。
   * @param {object} [rules] 启用的规则。
   * @param {boolean} [rules.functionDeclaration=true] 是否禁函数声明/函数表达式。
   * @param {boolean} [rules.consoleLog=false] 是否禁 `console.log(`。
   * @param {import("typescript").ScriptKind} [scriptKind] TypeScript 的 ScriptKind；省略时按 TS 解析。
   * @returns {{line: number, rule: string, snippet: string}[]} 违规列表（按源码顺序）。
   */
  static scanText(text: string, rules: { functionDeclaration?: boolean; consoleLog?: boolean } = {}, scriptKind = ts.ScriptKind.TS) {
    const wantFunction = rules.functionDeclaration ?? true;
    const wantConsoleLog = rules.consoleLog ?? false;
    const source = ts.createSourceFile('inline.ts', text, ts.ScriptTarget.Latest, true, scriptKind);
    const lines = text.split('\n');
    const violations = [];
    const report = (node, rule) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      violations.push({ line, rule, snippet: (lines[line - 1] ?? '').trim() });
    };
    const visit = (node) => {
      if (wantFunction) {
        if (ts.isFunctionDeclaration(node)) report(node, FUNCTION_DECLARATION_RULE);
        else if (ts.isFunctionExpression(node)) report(node, FUNCTION_EXPRESSION_RULE);
      }
      if (wantConsoleLog && StyleCheck.isConsoleLogCall(node)) report(node, CONSOLE_LOG_RULE);
      ts.forEachChild(node, visit);
    };
    visit(source);
    return violations;
  }

  /**
   * 判断节点是否是 `console.log(...)` 调用（属性访问或字符串下标两种写法）。
   *
   * @param {import('typescript').Node} node 待判定节点。
   * @returns {boolean} 是 `console.log` 调用返回 true。
   */
  static isConsoleLogCall(node) {
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    const isConsole = (expression) => ts.isIdentifier(expression) && expression.text === 'console';
    if (ts.isPropertyAccessExpression(callee)) {
      return callee.name.text === 'log' && isConsole(callee.expression);
    }
    if (ts.isElementAccessExpression(callee)) {
      const argument = callee.argumentExpression;
      return (
        argument !== undefined &&
        ts.isStringLiteralLike(argument) &&
        argument.text === 'log' &&
        isConsole(callee.expression)
      );
    }
    return false;
  }

  /**
   * 扫描一组文件。
   *
   * @param {readonly string[]} files 文件绝对路径。
   * @param {string} projectRoot 项目根（用于相对路径）。
   * @param {object} rules 启用的规则（同 `scanText`）。
   * @returns {{file: string, line: number, rule: string, snippet: string}[]} 违规列表。
   */
  static scanFiles(files, projectRoot, rules) {
    const violations = [];
    for (const file of files) {
      const scriptKind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
      const text = readFileSync(file, 'utf8');
      for (const violation of StyleCheck.scanText(text, rules, scriptKind)) {
        violations.push({ file: relative(projectRoot, file).split('\\').join('/'), ...violation });
      }
    }
    return violations;
  }

  /**
   * 全仓扫描。
   *
   * @param {string} root 项目根。
   * @returns {{violations: {file: string, line: number, rule: string, snippet: string}[],
   *   scanned: {src: number, scripts: number, tests: number, examples: number}}} 扫描结果。
   */
  static scan(root) {
    const projectRoot = resolve(root);
    const srcFiles = SourceGraph.walkSources(join(projectRoot, 'src'));
    const scriptFiles = SourceGraph.walkSources(join(projectRoot, 'scripts'), {
      extensions: ['.ts', '.mjs'],
      skipDeclarationFiles: true,
    }).filter((file) => !relative(projectRoot, file).split('\\').join('/').startsWith('scripts/eval/'));
    const testFiles = SourceGraph.walkSources(join(projectRoot, 'tests'));
    const exampleFiles = SourceGraph.walkSources(join(projectRoot, 'examples'), {
      extensions: ['.mjs'],
      skipDeclarationFiles: true,
    });
    const violations = [
      ...StyleCheck.scanFiles(srcFiles, projectRoot, {
        functionDeclaration: true,
        consoleLog: true,
      }),
      ...StyleCheck.scanFiles(scriptFiles, projectRoot, {
        functionDeclaration: true,
        consoleLog: false,
      }),
      ...StyleCheck.scanFiles(testFiles, projectRoot, {
        functionDeclaration: true,
        consoleLog: false,
      }),
      ...StyleCheck.scanFiles(exampleFiles, projectRoot, {
        functionDeclaration: true,
        consoleLog: false,
      }),
    ];
    return {
      violations,
      scanned: {
        src: srcFiles.length,
        scripts: scriptFiles.length,
        tests: testFiles.length,
        examples: exampleFiles.length,
      },
    };
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（第一个非 `--` 参数为根）。
   * @returns {number} 退出码（0 绿 / 1 红）。
   */
  static run(argv) {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    let result;
    try {
      result = StyleCheck.scan(root);
    } catch (error) {
      console.error(`[style:check] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (result.violations.length > 0) {
      console.error(`[style:check] 失败 —— ${String(result.violations.length)} 处风格违规：`);
      for (const violation of result.violations) {
        console.error(`  - ${violation.file}:${String(violation.line)} ${violation.rule}：${violation.snippet}`);
      }
      return 1;
    }
    console.log(
      `[style:check] OK —— src ${String(result.scanned.src)} 文件（零 function / 零 console.log） / ` +
        `scripts ${String(result.scanned.scripts)} 文件 / tests ${String(result.scanned.tests)} 文件 / ` +
        `examples ${String(result.scanned.examples)} 文件（零 function）`,
    );
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/styleCheck.ts` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (StyleCheck.isMain()) {
  process.exit(StyleCheck.run(process.argv.slice(2)));
}
