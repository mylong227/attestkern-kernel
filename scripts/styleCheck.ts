/**
 * 风格门禁：禁 `function`（src/tests/scripts/examples）与 `src` 内 `console.log`；
 * 用 TypeScript AST 判定（区分注释/字符串/正则，覆盖声明与表达式）。`scripts/eval/**` fixture 例外。
 * 用法：`npm run style:check`（并入 `npm run verify`）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';
import { CommentStripper } from './lib/commentStripper.ts';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 函数声明规则名（判据字符串，测试/文档按此断言）。 */
const FUNCTION_DECLARATION_RULE = 'function 声明';

/** 函数表达式规则名（`const f = function () {}`）。 */
const FUNCTION_EXPRESSION_RULE = 'function 表达式';

/** 内核源码里禁止的 stdout 直写。 */
const CONSOLE_LOG_RULE = 'console.log';

/** 启用的扫描规则（缺省：禁 function 声明/表达式、不查 console.log）。 */
export interface StyleScanRules {
  /** 是否禁函数声明/函数表达式。 */
  readonly functionDeclaration?: boolean;
  /** 是否禁 `console.log(`。 */
  readonly consoleLog?: boolean;
}

/** 一条风格违规（文本级：行号 + 规则 + 片段）。 */
export interface StyleViolation {
  /** 1 起算的行号。 */
  readonly line: number;
  /** 规则名。 */
  readonly rule: string;
  /** 命中的源码片段（已 trim）。 */
  readonly snippet: string;
}

/** 一条风格违规（文件级）。 */
export interface StyleFileViolation extends StyleViolation {
  /** 相对项目根的 POSIX 路径。 */
  readonly file: string;
}

/** 扫描面文件数统计。 */
export interface StyleScanSummary {
  /** src 文件数。 */
  readonly src: number;
  /** scripts 文件数。 */
  readonly scripts: number;
  /** tests 文件数。 */
  readonly tests: number;
  /** examples 文件数。 */
  readonly examples: number;
}

/** 全仓扫描结果。 */
export interface StyleScanResult {
  /** 违规列表。 */
  readonly violations: StyleFileViolation[];
  /** 扫描面统计。 */
  readonly scanned: StyleScanSummary;
}

export class StyleCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('StyleCheck 是纯静态类，禁止实例化');
  }

  /**
   * 去掉注释但保持行号（块注释/行注释的每个非换行字符变成空格；字符串内容保留）。
   *
   * @param text 源码文本。
   * @returns 等长（换行位置不变）的无注释文本。
   */
  public static stripComments(text: string): string {
    return CommentStripper.strip(text);
  }

  /**
   * 扫描一段文本。
   *
   * @param text 源码文本。
   * @param rules 启用的规则。
   * @param scriptKind TypeScript 的 ScriptKind；省略时按 TS 解析。
   * @returns 违规列表（按源码顺序）。
   */
  public static scanText(
    text: string,
    rules: StyleScanRules = {},
    scriptKind: ts.ScriptKind = ts.ScriptKind.TS,
  ): StyleViolation[] {
    const wantFunction = rules.functionDeclaration ?? true;
    const wantConsoleLog = rules.consoleLog ?? false;
    const source = ts.createSourceFile('inline.ts', text, ts.ScriptTarget.Latest, true, scriptKind);
    const lines = text.split('\n');
    const violations: StyleViolation[] = [];
    const report = (node: ts.Node, rule: string): void => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      violations.push({ line, rule, snippet: (lines[line - 1] ?? '').trim() });
    };
    const visit = (node: ts.Node): void => {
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
   * @param node 待判定节点。
   * @returns 是 `console.log` 调用返回 true。
   */
  public static isConsoleLogCall(node: ts.Node): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    const isConsole = (expression: ts.Expression): boolean =>
      ts.isIdentifier(expression) && expression.text === 'console';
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
   * @param files 文件绝对路径。
   * @param projectRoot 项目根（用于相对路径）。
   * @param rules 启用的规则（同 `scanText`）。
   * @returns 违规列表。
   */
  public static scanFiles(
    files: readonly string[],
    projectRoot: string,
    rules: StyleScanRules,
  ): StyleFileViolation[] {
    const violations: StyleFileViolation[] = [];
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
   * @param root 项目根。
   * @returns 扫描结果。
   */
  public static scan(root: string): StyleScanResult {
    const projectRoot = resolve(root);
    // `src` 也收 `.mjs`：`pluginWorkerMain.mjs` 是不可信插件的执行宿主，此前不在任何门禁的扫描范围。
    const srcFiles = SourceGraph.walkSources(join(projectRoot, 'src'), {
      extensions: ['.ts', '.mjs'],
      skipDeclarationFiles: true,
    });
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
   * @param argv 参数（第一个非 `--` 参数为根）。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    let result: StyleScanResult;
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
    if (result.scanned.src === 0 || result.scanned.scripts === 0 || result.scanned.tests === 0) {
      // 0 文件不是「零违规」：遍历/路径回归时必须红（先报违规，再报空扫描面）。
      console.error(
        `[style:check] 失败 —— 扫描面为空（src ${String(result.scanned.src)} / scripts ${String(result.scanned.scripts)} / tests ${String(result.scanned.tests)}）`,
      );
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
   * @returns 直接执行返回 true；被 import 返回 false。
   */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (StyleCheck.isMain()) {
  process.exit(StyleCheck.run(process.argv.slice(2)));
}
