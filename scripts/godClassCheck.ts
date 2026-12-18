/**
 * 上帝类棘轮：类体行数 / 方法数 / 最长方法行数超 `defaults/god-class-budget.json` 即红，
 * 基线只降不升（`--update` 只写实测下调值）。只扫 `src/**\/*.ts`。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-legacy';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 单个类实测。 */
interface ClassRow {
  readonly file: string;
  readonly name: string;
  readonly lines: number;
  readonly methods: number;
  /** 类内最长单方法行数（B4：`assemble`/`run` 203/176 行的超长方法棘轮口径）。 */
  readonly maxMethodLines: number;
}

/** 基线。 */
interface Budget {
  readonly maxLines: number;
  readonly maxMethods: number;
  readonly maxMethodLines: number;
}

/** 上帝类门禁（纯静态类）。 */
export class GodClassCheck {
  public static readonly BUDGET_PATH = 'defaults/god-class-budget.json';

  private constructor() {}

  /**
   * 扫描全部类（按行数降序）。「方法」口径含箭头函数属性——否则改写成箭头属性即可绕过棘轮。
   */
  public static scan(root: string): ClassRow[] {
    const rows: ClassRow[] = [];
    for (const absolute of SourceGraph.walkSources(join(resolve(root), 'src'))) {
      const text = readFileSync(absolute, 'utf8');
      const source = ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const visit = (node: ts.Node): void => {
        if (ts.isClassDeclaration(node) && node.name !== undefined) {
          const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
          const end = source.getLineAndCharacterOfPosition(node.getEnd()).line;
          const methodLines = node.members
            .filter((member) => GodClassCheck.isCallableMember(member))
            .map((member) => {
              const mStart = source.getLineAndCharacterOfPosition(member.getStart(source)).line;
              const mEnd = source.getLineAndCharacterOfPosition(member.getEnd()).line;
              return mEnd - mStart + 1;
            });
          rows.push({
            file: relative(resolve(root), absolute).split('\\').join('/'),
            name: node.name.text,
            lines: end - start + 1,
            methods: methodLines.length,
            maxMethodLines: methodLines.length > 0 ? Math.max(...methodLines) : 0,
          });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    return rows.sort((left, right) => right.lines - left.lines);
  }

  /**
   * 方法 / 构造器 / 箭头函数属性 / 函数表达式属性都计入方法口径。
   * @param member 类成员。
   * @returns 计入方法数与最长方法行数时为 true。
   */
  private static isCallableMember(member: ts.ClassElement): boolean {
    if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) return true;
    if (!ts.isPropertyDeclaration(member) || member.initializer === undefined) return false;
    return ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer);
  }

  /** 读基线；缺失即 fail-closed。 */
  public static budgetOf(root: string): Budget {
    const path = join(resolve(root), GodClassCheck.BUDGET_PATH);
    if (!existsSync(path)) throw new Error(`缺少 ${GodClassCheck.BUDGET_PATH}`);
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Budget>;
    if (typeof raw.maxLines !== 'number' || typeof raw.maxMethods !== 'number' ||
        typeof raw.maxMethodLines !== 'number') {
      throw new Error(`${GodClassCheck.BUDGET_PATH} 需要 maxLines / maxMethods / maxMethodLines`);
    }
    return { maxLines: raw.maxLines, maxMethods: raw.maxMethods, maxMethodLines: raw.maxMethodLines };
  }

  /** CLI：超基线即 exit 1；`--update` 只用实测下调基线。 */
  public static run(argv: readonly string[]): number {
    const root = resolve(argv.find((argument) => !argument.startsWith('--')) ?? '.');
    const update = argv.includes('--update');
    const rows = GodClassCheck.scan(root);
    if (rows.length === 0) {
      console.error('[god:check] 失败 —— 扫描面为空（0 个类不得判 OK）');
      return 1;
    }
    if (update) {
      const current = GodClassCheck.budgetOf(root);
      const actualLines = Math.max(...rows.map((row) => row.lines));
      const actualMethods = Math.max(...rows.map((row) => row.methods));
      const actualMethodLines = Math.max(...rows.map((row) => row.maxMethodLines));
      if (actualLines > current.maxLines || actualMethods > current.maxMethods ||
          actualMethodLines > current.maxMethodLines) {
        console.error(
          `[god:check] 基线只降不升：实测 ${String(actualLines)} 行 / ${String(actualMethods)} 方法` +
            ` / 最长方法 ${String(actualMethodLines)} 行` +
            ` 高于基线 ${String(current.maxLines)} / ${String(current.maxMethods)} / ${String(current.maxMethodLines)}（先拆类/拆方法，不能用 --update 抬高）`,
        );
        return 1;
      }
      writeFileSync(
        join(root, GodClassCheck.BUDGET_PATH),
        `${JSON.stringify({ maxLines: actualLines, maxMethods: actualMethods, maxMethodLines: actualMethodLines }, null, 2)}\n`,
      );
      console.log(
        `[god:check] 基线已下调：maxLines=${String(actualLines)} maxMethods=${String(actualMethods)} maxMethodLines=${String(actualMethodLines)}`,
      );
      return 0;
    }
    const budget = GodClassCheck.budgetOf(root);
    const hits = rows.filter(
      (row) => row.lines > budget.maxLines || row.methods > budget.maxMethods || row.maxMethodLines > budget.maxMethodLines,
    );
    for (const row of hits.slice(0, 10)) {
      console.error(`  - ${row.file} ${row.name}: ${String(row.lines)} 行 / ${String(row.methods)} 方法 / 最长方法 ${String(row.maxMethodLines)} 行`);
    }
    if (hits.length > 0) {
      console.error(`[god:check] 失败 —— ${String(hits.length)} 个类超基线（拆类/拆方法后跑 --update 下调）`);
      return 1;
    }
    console.log(
      `[god:check] OK —— ${String(rows.length)} 个类，最大 ${String(rows[0]?.lines ?? 0)} 行 / ` +
        `${String(Math.max(...rows.map((row) => row.methods)))} 方法 / 最长方法 ${String(Math.max(...rows.map((row) => row.maxMethodLines)))} 行（基线只降不升）`,
    );
    return 0;
  }

  /** 是否由 node 直接执行。 */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (GodClassCheck.isMain()) {
  process.exit(GodClassCheck.run(process.argv.slice(2)));
}
