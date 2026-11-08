/**
 * 风格门禁：把仓库宪法里两条**可机检**的铁律变成红灯。
 *
 *  1. 全仓禁 `function` 声明（`src/**\/*.ts` 与真实脚本代码 `scripts/**\/*.mjs`）——
 *     领域逻辑收进类方法，一次性闭包用 `const` 箭头（AGENTS.md §2 第 1 条）；
 *  2. `src/**\/*.ts` 禁 `console.log(`——内核日志必须走注入的 `RuntimeTelemetry` 端口，
 *     直接写 stdout 会污染宿主进程（也绕开可审计性）。
 *
 * 扫描口径（防误报）：
 *  - 先剥注释（块注释按行数保留换行，行号不漂移）；注释里的示例不算违规；
 *  - 只认**函数声明**正则（`function name(` / `function* name(` / `async function name(`），
 *    因此 `typeof x === 'function'`、`'function'` 字符串、`(?:const|class|function)` 这类
 *    正则字面量不会被误判；
 *  - `scripts/eval/**` 是评测 fixture（可能要故意保留旧形态），整目录排除；
 *    `examples/**` 不在扫描根内。
 *
 * 用法：`npm run style:check`（并入 `npm run verify`）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.mjs';

/** 函数声明（含 generator / async）：只匹配「声明」，不匹配 typeof / 字符串 / 正则字面量。 */
const FUNCTION_DECLARATION = /\b(?:async\s+)?function\s*\*?\s+[A-Za-z_$][\w$]*\s*\(/g;

/** 内核源码里禁止的 stdout 直写。 */
const CONSOLE_LOG = /\bconsole\.log\s*\(/g;

export class StyleCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('StyleCheck 是纯静态类，禁止实例化');
  }

  /**
   * 去掉注释但保持行号（块注释的每个非换行字符变成空格）。
   *
   * @param {string} text 源码文本。
   * @returns {string} 同长度（换行位置不变）的无注释文本。
   */
  static stripComments(text) {
    return text
      .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
      .replace(/(^|\n)[ \t]*\/\/.*(?=\n|$)/g, (line) => line.replace(/[^\n]/g, ' '));
  }

  /**
   * 扫描一段文本。
   *
   * @param {string} text 源码文本。
   * @param {object} rules 启用的规则。
   * @param {boolean} [rules.functionDeclaration=true] 是否禁函数声明。
   * @param {boolean} [rules.consoleLog=false] 是否禁 `console.log(`。
   * @returns {{line: number, rule: string, snippet: string}[]} 违规列表。
   */
  static scanText(text, rules = {}) {
    const code = StyleCheck.stripComments(text);
    const violations = [];
    const report = (pattern, rule) => {
      for (const match of code.matchAll(pattern)) {
        const line = code.slice(0, match.index).split('\n').length;
        const snippet = (text.split('\n')[line - 1] ?? '').trim();
        violations.push({ line, rule, snippet });
      }
    };
    if (rules.functionDeclaration ?? true) report(FUNCTION_DECLARATION, 'function 声明');
    if (rules.consoleLog ?? false) report(CONSOLE_LOG, 'console.log');
    return violations;
  }

  /**
   * 全仓扫描。
   *
   * @param {string} root 项目根。
   * @returns {{violations: {file: string, line: number, rule: string, snippet: string}[],
   *   scanned: {src: number, scripts: number}}} 扫描结果。
   */
  static scan(root) {
    const projectRoot = resolve(root);
    const violations = [];
    const srcFiles = SourceGraph.walkSources(join(projectRoot, 'src'));
    for (const file of srcFiles) {
      const text = readFileSync(file, 'utf8');
      for (const violation of StyleCheck.scanText(text, { functionDeclaration: true, consoleLog: true })) {
        violations.push({ file: relative(projectRoot, file).split('\\').join('/'), ...violation });
      }
    }
    const scriptFiles = SourceGraph.walkSources(join(projectRoot, 'scripts'), {
      extensions: ['.mjs'],
      skipDeclarationFiles: true,
    }).filter((file) => !relative(projectRoot, file).split('\\').join('/').startsWith('scripts/eval/'));
    for (const file of scriptFiles) {
      const text = readFileSync(file, 'utf8');
      for (const violation of StyleCheck.scanText(text, { functionDeclaration: true, consoleLog: false })) {
        violations.push({ file: relative(projectRoot, file).split('\\').join('/'), ...violation });
      }
    }
    return { violations, scanned: { src: srcFiles.length, scripts: scriptFiles.length } };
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
        `scripts ${String(result.scanned.scripts)} 文件（零 function）`,
    );
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/styleCheck.mjs` 直接执行。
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
