/**
 * 上帝类巡检（报告，不进门禁）：按类统计**行数 / 方法数 / 公开方法数 / 最大方法行数**。
 *
 * 判据（经验阈值，用于挑候选中重构，不是硬门禁）：
 *  - 类体 > 700 行；
 *  - 方法数 > 20；
 *  - 单个方法 > 150 行。
 *
 * 用法：`npm run god:report [-- --top=40]`
 */
import { readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { SourceGraph } from './lib/sourceGraph.mjs';

/** 上帝类阈值。 */
const BUDGETS = { lines: 700, methods: 20, methodLines: 150 };

/**
 * 白名单：**纯文案/常量目录 facade**。每个方法只是一个分域 typed accessor，没有分支/状态，
 * 拆成多个类只会让调用点更碎；不计入方法数预算（仍打印度量供审阅）。
 */
const EXEMPT = new Map([
  [
    'src/kernel/util/harnessTexts.ts#HarnessTexts',
    '纯文案目录 facade：每个方法是一个分域 typed accessor，无复杂度',
  ],
]);

export class GodClassReport {
  constructor() {
    throw new Error('GodClassReport 是纯静态类');
  }

  /**
   * 扫描全部类。
   *
   * @param {string} root 项目根。
   * @returns {object[]} 按方法总行数降序。
   */
  static scan(root) {
    const rows = [];
    for (const file of SourceGraph.walkSources(join(root, 'src'))) {
      const text = readFileSync(file, 'utf8');
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      for (const statement of source.statements) {
        if (!ts.isClassDeclaration(statement) || statement.name === undefined) continue;
        let methods = 0;
        let publicMethods = 0;
        let methodLines = 0;
        let maxMethod = { name: '', lines: 0 };
        let fields = 0;
        for (const member of statement.members) {
          if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) {
            const start = source.getLineAndCharacterOfPosition(member.getStart(source)).line;
            const end = source.getLineAndCharacterOfPosition(member.getEnd()).line;
            const lines = end - start + 1;
            if (ts.isMethodDeclaration(member)) {
              methods += 1;
              const isPublic =
                member.modifiers === undefined ||
                !member.modifiers.some(
                  (modifier) =>
                    modifier.kind === ts.SyntaxKind.PrivateKeyword ||
                    modifier.kind === ts.SyntaxKind.ProtectedKeyword,
                );
              if (isPublic) publicMethods += 1;
            }
            methodLines += lines;
            if (lines > maxMethod.lines) {
              maxMethod = { name: member.name?.getText() ?? 'constructor', lines };
            }
          } else if (ts.isPropertyDeclaration(member)) {
            fields += 1;
          }
        }
        const startLine = source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1;
        const endLine = source.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
        rows.push({
          file: relative(root, file).split('\\').join('/'),
          name: statement.name.text,
          lines: endLine - startLine + 1,
          methods,
          publicMethods,
          methodLines,
          maxMethod,
          fields,
        });
      }
    }
    rows.sort((a, b) => b.methodLines - a.methodLines || b.lines - a.lines);
    return rows;
  }

  /**
   * 是否超过任一预算。
   *
   * @param {object} row 类度量。
   * @returns {string[]} 命中的预算说明。
   */
  static violations(row) {
    const hits = [];
    if (row.lines > BUDGETS.lines) hits.push(`类> ${String(BUDGETS.lines)} 行`);
    if (row.methods > BUDGETS.methods) hits.push(`方法> ${String(BUDGETS.methods)}`);
    if (row.maxMethod.lines > BUDGETS.methodLines) {
      hits.push(`方法行> ${String(BUDGETS.methodLines)}`);
    }
    return hits;
  }

  /**
   * 报告一行。
   *
   * @param {object} row 类度量。
   * @param {string[]} hits 超预算项。
   * @returns {string} 行文本。
   */
  static lineOf(row, hits) {
    const key = `${row.file}#${row.name}`;
    const exempt = EXEMPT.get(key);
    const suffix =
      exempt !== undefined
        ? `  [exempt: ${exempt}]`
        : hits.length > 0
          ? `  [${hits.join(', ')}]`
          : '';
    return (
      `${String(row.lines).padStart(4)}L ${String(row.methods).padStart(2)}m/${String(row.publicMethods).padStart(2)}pub ` +
      `max=${`${row.maxMethod.name}:${String(row.maxMethod.lines)}`.padEnd(22)} ${row.file}  ${row.name}${suffix}`
    );
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（`--top=N`）。
   * @returns {number} 退出码（报告恒 0；`--check` 时超预算为 1）。
   */
  static run(argv) {
    const topArg = argv.find((arg) => arg.startsWith('--top='));
    const top = topArg === undefined ? 30 : Number(topArg.slice('--top='.length));
    const check = argv.includes('--check');
    const rows = GodClassReport.scan(resolve('.'));
    const rowsToCheck = check ? rows : rows.slice(0, top);
    let over = 0;
    for (const row of rowsToCheck) {
      const hits = GodClassReport.violations(row);
      const exempt = EXEMPT.has(`${row.file}#${row.name}`);
      if (hits.length > 0 && !exempt) over += 1;
      console.log(GodClassReport.lineOf(row, hits));
    }
    console.log(
      `\n[god:report] ${String(rows.length)} 个类；扫描 ${String(rowsToCheck.length)} 个；` +
        `超预算 ${String(over)} 个；预算 = 类 ≤${String(BUDGETS.lines)} 行 / 方法 ≤${String(BUDGETS.methods)} / ` +
        `单方法 ≤${String(BUDGETS.methodLines)} 行（文案 facade 白名单 ${String(EXEMPT.size)} 个）`,
    );
    return check && over > 0 ? 1 : 0;
  }
}

process.exit(GodClassReport.run(process.argv.slice(2)));
