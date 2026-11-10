/**
 * 文档测试计数门禁：README 声称的「<n> 文件 / <m> 用例」必须与 `tests/**\/*.test.ts` 实测一致。
 *
 * 为什么需要（2026-11-08 审计 P2）：README 写 147/765、CHANGELOG 写 152/778、真实 156/786——
 * 三处数字互相矛盾且没有机检，文档的「测试规模」承诺变成随缘文学。本门禁把 README 的
 * 声明当**可证伪断言**：文件数必须**精确**等于 `tests/**\/*.test.ts` 数量；用例数必须
 * **不少于**这些文件里 `test(` / `it(` 的声明行数。
 *
 * 为什么用例只是下界：`it.each` / `test.each` 在命中行只算一条声明，但 vitest 运行时会展开成
 * 多条用例（本仓实测 942 条声明 → 953 个用例）。静态扫描无法复现展开数，因此把 README 的
 * 用例数当**下界**校验：写少了（如仍是旧的 786）即红，写「npm test 尾部实测值」（953）则通过。
 * 2026-11-10 增补上界（声明数 ×1.1 + 20）：旧判据只看下界，写「999999 用例」也能绿。
 * 文档正文应同时给出「数字以 npm test 尾部输出为准」的提示。
 *
 * fail-closed：README 缺失、没有任何计数声明、或 tests 目录缺失都算红——「读不到」不等于「一致」。
 *
 * 用法：`npm run doc:check`（`npm run verify` 在 `npm test` 之后调用）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.mjs';

/** 用例声明行（与 planCheck m0-tests 同口径）。 */
const CASE_DECLARATION = /^\s*(?:it|test)(?:\.\w+)?\s*\(/gm;

/** README 的计数声明：`156 文件 / 786 用例`（允许千分位与粗体）。 */
const CLAIM = /(\d[\d,]*)\s*文件\s*\/\s*(\d[\d,]*)\s*用例/g;

export class DocCountsCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('DocCountsCheck 是纯静态类，禁止实例化');
  }

  /**
   * 统计测试文件与用例声明数。
   *
   * @param {string} root 项目根（含 `tests/`）。
   * @returns {{files: number, cases: number, paths: string[]}} 实测计数。
   */
  static countTests(root) {
    const testsDir = join(root, 'tests');
    if (!existsSync(testsDir)) {
      throw new Error(`缺少 tests/ 目录：${testsDir}`);
    }
    const paths = SourceGraph.walkSources(testsDir, {
      extensions: ['.test.ts'],
      skipDeclarationFiles: true,
      sorted: true,
    });
    let cases = 0;
    for (const path of paths) {
      const text = readFileSync(path, 'utf8');
      cases += (text.match(CASE_DECLARATION) ?? []).length;
    }
    return { files: paths.length, cases, paths: paths.map((path) => relative(root, path).split('\\').join('/')) };
  }

  /**
   * 解析 README 中的计数声明。
   *
   * @param {string} text README 全文。
   * @returns {{files: number, cases: number, raw: string}[]} 声明列表（按出现顺序）。
   */
  static parseClaims(text) {
    const claims = [];
    for (const match of text.matchAll(CLAIM)) {
      claims.push({
        files: Number.parseInt(match[1].replaceAll(',', ''), 10),
        cases: Number.parseInt(match[2].replaceAll(',', ''), 10),
        raw: match[0],
      });
    }
    return claims;
  }

  /**
   * 对账 README 声明与实测计数。
   *
   * @param {string} root 项目根。
   * @returns {{ok: boolean, actual: {files: number, cases: number}, claims: object[], problems: string[]}} 结果。
   */
  static evaluate(root) {
    const actual = DocCountsCheck.countTests(root);
    const readmePath = join(root, 'README.md');
    if (!existsSync(readmePath)) {
      return {
        ok: false,
        actual,
        claims: [],
        problems: [`缺少 README.md：无法核对「${String(actual.files)} 文件 / ${String(actual.cases)} 用例」`],
      };
    }
    const claims = DocCountsCheck.parseClaims(readFileSync(readmePath, 'utf8'));
    if (claims.length === 0) {
      return {
        ok: false,
        actual,
        claims,
        problems: [
          `README.md 未声明「<n> 文件 / <m> 用例」：实测 ${String(actual.files)} 文件 / ${String(actual.cases)} 用例，无声明即无法对账`,
        ],
      };
    }
    const problems = [];
    for (const claim of claims) {
      if (claim.files !== actual.files) {
        problems.push(
          `README.md 声称「${claim.raw}」：文件数应为 ${String(actual.files)}（实测 ${String(actual.files)} 个 *.test.ts）`,
        );
        continue;
      }
      if (claim.cases < actual.cases) {
        problems.push(
          `README.md 声称「${claim.raw}」：用例数不得少于声明数 ${String(actual.cases)}` +
            '（it.each 展开后以 `npm test` 尾部为准），当前数字已过期',
        );
      } else if (claim.cases > Math.ceil(actual.cases * 1.1) + 20) {
        // 上界（2026-11-10 机检硬化）：静态声明数是下界、实跑展开数通常略高；
        // 但写「999999 用例」也能过旧判据——超过 10% + 20 的余量即视为虚报。
        problems.push(
          `README.md 声称「${claim.raw}」：用例数明显高于实测声明数 ${String(actual.cases)}` +
            '（只允许 it.each 展开的少量余量），疑似虚报',
        );
      }
    }
    return { ok: problems.length === 0, actual, claims, problems };
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径；第一个非 `--` 参数为根）。
   * @returns {number} 退出码（0 绿 / 1 红）。
   */
  static run(argv) {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    let result;
    try {
      result = DocCountsCheck.evaluate(root);
    } catch (error) {
      console.error(`[doc:check] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (!result.ok) {
      console.error('[doc:check] 失败 —— 文档测试计数与实测不符：');
      for (const problem of result.problems) console.error(`  - ${problem}`);
      return 1;
    }
    console.log(
      `[doc:check] OK —— README 计数与实测一致：${String(result.actual.files)} 文件 / ${String(result.actual.cases)} 用例`,
    );
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/docCountsCheck.mjs` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (DocCountsCheck.isMain()) {
  process.exit(DocCountsCheck.run(process.argv.slice(2)));
}
