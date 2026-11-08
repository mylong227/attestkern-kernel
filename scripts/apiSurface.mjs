/**
 * 公开 API 面门禁：统计 `src/index.ts` 的导出符号数（含 `export *` 展开、
 * 命名空间导出按成员展开），超过上限即失败；并做 **golden 快照比对**：
 *
 *  - `scripts/api-golden.json` 记录上一版公开符号全集；
 *  - 任何**删除/改名/新增**都使 `--check` 变红——把符号搬进/搬出公开面
 *    必须显式 `--update-golden`（并记 CHANGELOG），杜绝「顺手删一个公开符号」
 *    不可见的破坏（2026-11-04 M4.7，盘点 §4.4 结构性缺口）。
 *
 * 2026-11-08 审计 P0（两处 fail-open）：
 *  1. `--check` 在 golden 缺失时**静默降级**成「只查上限」并退出 0——快照文件被删/改名
 *     就再也没人拦漂移。现缺失即红（fail-closed）。
 *  2. 上限检查原本在 `--update-golden` 之后：可以先写入 61 符号的快照，再在后续 `--check`
 *     才发现超限。现上限检查提前到**任何写盘之前**。
 *
 * 用法：
 *   node scripts/apiSurface.mjs                 # 打印清单
 *   node scripts/apiSurface.mjs --check         # 超限 / 快照漂移 / 快照缺失 → 退出码 1
 *   node scripts/apiSurface.mjs --update-golden # 显式接受当前清单为新快照（超限则拒绝）
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_PUBLIC_SYMBOLS, computePublicSymbols } from './publicSurface.mjs';

export class ApiSurfaceGate {
  /** golden 快照路径（唯一事实源；`--check` 缺失即失败）。 */
  static GOLDEN_PATH = join(dirname(fileURLToPath(import.meta.url)), 'api-golden.json');

  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ApiSurfaceGate 是纯静态类，禁止实例化');
  }

  /**
   * 公开面上限检查（必须在 `--update-golden` 写盘之前调用）。
   *
   * @param {readonly string[]} exported 当前公开符号。
   * @returns {string[]} 问题列表（空数组 = 未超限）。
   */
  static capProblems(exported) {
    if (exported.length <= MAX_PUBLIC_SYMBOLS) return [];
    return [
      `公开面超限：${String(exported.length)} > ${String(MAX_PUBLIC_SYMBOLS)}。` +
        '新增导出前先确认「谁会用」，并优先收进子路径而不是顶层。',
    ];
  }

  /**
   * golden 快照漂移比对。
   *
   * @param {readonly string[]} exported 当前公开符号。
   * @param {readonly string[]|undefined} goldenSymbols 快照符号；undefined = 快照缺失。
   * @returns {{problems: string[], removed: string[], added: string[]}} 比对结果。
   */
  static goldenProblems(exported, goldenSymbols) {
    if (goldenSymbols === undefined) {
      return {
        problems: [
          `缺少 ${ApiSurfaceGate.GOLDEN_PATH}：无法做公开面快照比对（fail-closed：缺失不等于放行）——` +
            '请从版本库恢复该文件，或显式 --update-golden 重建并记 CHANGELOG',
        ],
        removed: [],
        added: [],
      };
    }
    const removed = goldenSymbols.filter((symbol) => !exported.includes(symbol));
    const added = exported.filter((symbol) => !goldenSymbols.includes(symbol));
    if (removed.length === 0 && added.length === 0) return { problems: [], removed, added };
    return {
      problems: [
        '公开面快照漂移（删除/改名/新增必须显式 --update-golden 并记 CHANGELOG）：',
        ...removed.map((symbol) => `  - 消失: ${symbol}`),
        ...added.map((symbol) => `  - 新增: ${symbol}`),
      ],
      removed,
      added,
    };
  }

  /**
   * 读取 golden 快照（缺失/坏 JSON/形状不对都转成问题列表，不抛裸异常）。
   *
   * @param {string} path 快照路径。
   * @returns {{symbols: string[]}|{problems: string[]}} 解析结果。
   */
  static readGolden(path) {
    if (!existsSync(path)) {
      return ApiSurfaceGate.goldenProblems([], undefined);
    }
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      if (!Array.isArray(parsed?.symbols)) {
        return { problems: [`${path} 形状不对：缺少 symbols 数组`] };
      }
      return { symbols: parsed.symbols };
    } catch (error) {
      return { problems: [`读取 ${path} 失败：${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {number} 退出码（0 绿 / 1 红）。
   */
  static run(argv) {
    const exported = computePublicSymbols();
    console.log(`public symbols: ${exported.length}/${MAX_PUBLIC_SYMBOLS}`);
    console.log(exported.map((name) => `  - ${name}`).join('\n'));

    // 上限先行：任何写盘之前就必须过这一关（2026-11-08 审计 P0）。
    const cap = ApiSurfaceGate.capProblems(exported);
    if (cap.length > 0) {
      console.error(`\n${cap.join('\n')}`);
      return 1;
    }

    if (argv.includes('--update-golden')) {
      writeFileSync(ApiSurfaceGate.GOLDEN_PATH, JSON.stringify({ symbols: exported }, null, 2) + '\n');
      console.log(`\ngolden 快照已更新：${ApiSurfaceGate.GOLDEN_PATH}`);
      return 0;
    }

    if (!argv.includes('--check')) return 0;

    const golden = ApiSurfaceGate.readGolden(ApiSurfaceGate.GOLDEN_PATH);
    if (!('symbols' in golden)) {
      console.error(`\n${golden.problems.join('\n')}`);
      return 1;
    }
    const compare = ApiSurfaceGate.goldenProblems(exported, golden.symbols);
    if (compare.problems.length > 0) {
      console.error(`\n${compare.problems.join('\n')}`);
      return 1;
    }
    console.log(`golden 快照一致（${String(exported.length)} 符号）`);
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/apiSurface.mjs` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ApiSurfaceGate.isMain()) {
  process.exit(ApiSurfaceGate.run(process.argv.slice(2)));
}
