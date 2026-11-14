/**
 * 文档计数门禁：README + BOUNDARY 的「<n> 文件 / <m> 用例」与 BOUNDARY 的层行数必须可证伪。
 *
 * 为什么需要（2026-11-08 审计 P2）：README 写 147/765、CHANGELOG 写 152/778、真实 156/786——
 * 三处数字互相矛盾且没有机检，文档的「测试规模」承诺变成随缘文学。本门禁把文档的
 * 声明当**可证伪断言**：文件数必须**精确**等于 `tests/**\/*.test.ts` 数量；用例数必须
 * **不少于**这些文件里 `test(` / `it(` 的声明行数。
 *
 * 为什么用例只是下界：`it.each` / `test.each` 在命中行只算一条声明，但 vitest 运行时会展开成
 * 多条用例（本仓实测 942 条声明 → 953 个用例）。静态扫描无法复现展开数，因此把声明的
 * 用例数当**下界**校验：写少了（如仍是旧的 786）即红，写「npm test 尾部实测值」（953）则通过。
 * 2026-11-10 增补上界（声明数 ×1.1 + 20）：旧判据只看下界，写「999999 用例」也能绿。
 * 文档正文应同时给出「数字以 npm test 尾部输出为准」的提示。
 *
 * 2026-11-14 扩面（M76 盘点账外项）：BOUNDARY 是随包发布的「边界事实」文档，却写死
 * 248 文件 / 1200 用例与三行层行数（contracts 10.5K / kernel 119K / protocols 11.5K），
 * 实际 339 / 1513→1524 与 12.4K / 136.8K / 12.4K——只查 README 等于给边界事实留了
 * 无门禁区。现在同一套口径同时校 BOUNDARY：测试声明 + 三行「行数（约）」都要对得上
 * （行数按 planCheck 同口径计数，允许 ±0.2K 的「约」）。
 *
 * fail-closed：README / BOUNDARY 缺失、没有任何计数声明、或 tests 目录缺失都算红——
 * 「读不到」不等于「一致」。
 *
 * 用法：`npm run doc:check`（`npm run verify` 在 `npm test` 之后调用）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.mjs';

/** 用例声明行（与 planCheck m0-tests 同口径）。 */
const CASE_DECLARATION = /^\s*(?:it|test)(?:\.\w+)?\s*\(/gm;

/** 文档的计数声明：`156 文件 / 786 用例`（允许千分位与粗体）。 */
const CLAIM = /(\d[\d,]*)\s*文件\s*\/\s*(\d[\d,]*)\s*用例/g;

/** BOUNDARY 目录表的层行数行：`| \`src/kernel\` | 119K | …`。 */
const LAYER_ROW = /^\|\s*`(src\/(?:contracts|kernel|protocols))`\s*\|\s*([\d.]+)K\s*\|/gm;

/** 行数允许误差（K 行；「约」的语义边界，超过即视为陈旧）。 */
const LAYER_TOLERANCE_K = 0.2;

/** 必须出现在 BOUNDARY 目录表里的三层。 */
const REQUIRED_LAYERS = ['src/contracts', 'src/kernel', 'src/protocols'];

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
   * 解析文档中的计数声明。
   *
   * @param {string} text 文档全文。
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
   * 解析 BOUNDARY 目录表的层行数声明。
   *
   * @param {string} text BOUNDARY 全文。
   * @returns {{layer: string, thousandLines: number, raw: string}[]} 层行数行。
   */
  static parseLayerRows(text) {
    const rows = [];
    for (const match of text.matchAll(LAYER_ROW)) {
      rows.push({ layer: match[1], thousandLines: Number.parseFloat(match[2]), raw: match[0].trim() });
    }
    return rows;
  }

  /**
   * 实测三层源码行数（口径与 `plan:check` 的 m4-source-lines / ARCHITECTURE 依赖图快照一致：
   * `split('\n').length`，即文件末尾换行也计入一行——全仓历史数字都按此口径，不另立新标准）。
   *
   * @param {string} root 项目根。
   * @returns {Record<string, number>} 层 → 行数；目录缺失记 0（夹具场景）。
   */
  static countLayerLines(root) {
    const out = {};
    for (const layer of REQUIRED_LAYERS) {
      const dir = join(root, layer);
      if (!existsSync(dir)) {
        out[layer] = 0;
        continue;
      }
      let lines = 0;
      for (const path of SourceGraph.walkSources(dir, {
        extensions: ['.ts'],
        skipDeclarationFiles: false,
        sorted: true,
      })) {
        lines += DocCountsCheck.physicalLines(readFileSync(path, 'utf8'));
      }
      out[layer] = lines;
    }
    return out;
  }

  /**
   * 文本的行数（`split('\n').length`，与既有全仓口径一致）。
   *
   * @param {string} text 文件全文。
   * @returns {number} 行数。
   */
  static physicalLines(text) {
    return text.split('\n').length;
  }

  /**
   * 校验一份文档里的全部计数声明。
   *
   * @param {string} where 文档名（错误信息定位）。
   * @param {readonly {files: number, cases: number, raw: string}[]} claims 声明列表。
   * @param {{files: number, cases: number}} actual 实测计数。
   * @returns {string[]} 问题列表（空 = 通过）。
   */
  static problemsOfClaims(where, claims, actual) {
    const problems = [];
    for (const claim of claims) {
      if (claim.files !== actual.files) {
        problems.push(
          `${where} 声称「${claim.raw}」：文件数应为 ${String(actual.files)}（实测 ${String(actual.files)} 个 *.test.ts）`,
        );
        continue;
      }
      if (claim.cases < actual.cases) {
        problems.push(
          `${where} 声称「${claim.raw}」：用例数不得少于声明数 ${String(actual.cases)}` +
            '（it.each 展开后以 `npm test` 尾部为准），当前数字已过期',
        );
      } else if (claim.cases > Math.ceil(actual.cases * 1.1) + 20) {
        problems.push(
          `${where} 声称「${claim.raw}」：用例数明显高于实测声明数 ${String(actual.cases)}` +
            '（只允许 it.each 展开的少量余量），疑似虚报',
        );
      }
    }
    return problems;
  }

  /**
   * 对账 README + BOUNDARY 声明与实测计数。
   *
   * @param {string} root 项目根。
   * @returns {{ok: boolean, actual: {files: number, cases: number}, claims: object[], problems: string[]}} 结果。
   */
  static evaluate(root) {
    const actual = DocCountsCheck.countTests(root);
    const problems = [];
    const readmePath = join(root, 'README.md');
    let claims = [];
    if (!existsSync(readmePath)) {
      problems.push(`缺少 README.md：无法核对「${String(actual.files)} 文件 / ${String(actual.cases)} 用例」`);
    } else {
      claims = DocCountsCheck.parseClaims(readFileSync(readmePath, 'utf8'));
      if (claims.length === 0) {
        problems.push(
          `README.md 未声明「<n> 文件 / <m> 用例」：实测 ${String(actual.files)} 文件 / ${String(actual.cases)} 用例，无声明即无法对账`,
        );
      } else {
        problems.push(...DocCountsCheck.problemsOfClaims('README.md', claims, actual));
      }
    }

    const boundaryPath = join(root, 'docs', 'BOUNDARY.md');
    if (!existsSync(boundaryPath)) {
      problems.push('缺少 docs/BOUNDARY.md：边界事实文档缺失，无法核对测试/行数声明（fail-closed）');
    } else {
      const boundaryText = readFileSync(boundaryPath, 'utf8');
      const boundaryClaims = DocCountsCheck.parseClaims(boundaryText);
      if (boundaryClaims.length === 0) {
        problems.push(
          `docs/BOUNDARY.md 未声明「<n> 文件 / <m> 用例」：实测 ${String(actual.files)} 文件 / ${String(actual.cases)} 用例，无声明即无法对账`,
        );
      } else {
        problems.push(...DocCountsCheck.problemsOfClaims('docs/BOUNDARY.md', boundaryClaims, actual));
      }
      const rows = DocCountsCheck.parseLayerRows(boundaryText);
      const layers = new Set(rows.map((row) => row.layer));
      for (const layer of REQUIRED_LAYERS) {
        if (!layers.has(layer)) {
          problems.push(`docs/BOUNDARY.md 缺少 \`${layer}\` 的「行数（约）」行（三行必须齐全）`);
        }
      }
      const actualLines = DocCountsCheck.countLayerLines(root);
      for (const row of rows) {
        const actualK = (actualLines[row.layer] ?? 0) / 1000;
        if (Math.abs(actualK - row.thousandLines) > LAYER_TOLERANCE_K) {
          problems.push(
            `docs/BOUNDARY.md 声称 \`${row.layer}\` 约 ${String(row.thousandLines)}K 行：实测 ${actualK.toFixed(1)}K` +
              `（允许 ±${String(LAYER_TOLERANCE_K)}K）`,
          );
        }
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
      console.error('[doc:check] 失败 —— 文档计数与实测不符：');
      for (const problem of result.problems) console.error(`  - ${problem}`);
      return 1;
    }
    console.log(
      `[doc:check] OK —— README + BOUNDARY 计数与实测一致：${String(result.actual.files)} 文件 / ${String(result.actual.cases)} 用例声明`,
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
