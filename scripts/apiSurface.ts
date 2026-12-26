/**
 * 公开 API 面门禁：统计 `src/index.ts` 的导出符号数（含 `export *` 展开、
 * 命名空间导出按成员展开），超过上限即失败；并做 **golden 快照比对**：
 *
 *  - `scripts/api-golden.json` 按 `package.json#exports` 的全部显式入口记录导出名、
 *    类型或值、可达声明（顶层稳定面、12 个保留子路径与错误目录入口）；
 *  - `scripts/api-wildcards.json` 只登记存量通配转发，在更新符号快照前独立核对。
 *  - 任何**删除/改名/新增/签名变化**都使 `--check` 变红——把符号搬进/搬出公开面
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
 *   node scripts/apiSurface.ts                 # 打印清单
 *   node scripts/apiSurface.ts --check         # 超限 / 全入口快照漂移 / 快照缺失 → 退出码 1
 *   node scripts/apiSurface.ts --update-golden # 显式接受当前清单为新快照（超限则拒绝）
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_PUBLIC_SYMBOLS, PublicSurface, ROOT } from './publicSurface.ts';
import type { EntrySignatures } from './publicSignatures.ts';

const GOLDEN_PATH = join(ROOT, 'scripts', 'api-golden.json');
const WILDCARDS_PATH = join(ROOT, 'scripts', 'api-wildcards.json');

/** golden 快照比对结果（三条列表都按符号名给出）。 */
export interface GoldenComparison {
  /** 问题列表（空 = 无漂移）。 */
  readonly problems: string[];
  /** 快照里消失的符号。 */
  readonly removed: string[];
  /** 相对快照新增的符号。 */
  readonly added: string[];
}

/** 读取全部入口签名快照，或返回缺失、坏 JSON 和无效结构等问题。 */
export type GoldenReadResult =
  | { readonly entries: Readonly<Record<string, EntrySignatures>> }
  | { readonly problems: string[] };

export class ApiSurfaceGate {
  private readonly readText: (path: string) => string;
  private readonly writeText: (path: string, text: string) => void;

  public constructor(readText: (path: string) => string, writeText: (path: string, text: string) => void) {
    this.readText = readText;
    this.writeText = writeText;
  }

  /**
   * 公开面上限检查（必须在 `--update-golden` 写盘之前调用）。
   *
   * @param exported 当前公开符号。
   * @returns 问题列表（空数组 = 未超限）。
   */
  public static capProblems(exported: readonly string[]): string[] {
    if (exported.length <= MAX_PUBLIC_SYMBOLS) return [];
    return [
      `公开面超限：${String(exported.length)} > ${String(MAX_PUBLIC_SYMBOLS)}。` +
        '新增导出前先确认「谁会用」，并优先收进子路径而不是顶层。',
    ];
  }

  /**
   * golden 快照漂移比对。
   *
   * @param exported 当前公开符号。
   * @param goldenSymbols 快照符号；undefined = 快照缺失。
   * @returns 比对结果。
   */
  public static goldenProblems(
    exported: readonly string[],
    goldenSymbols: readonly string[] | undefined,
  ): GoldenComparison {
    if (goldenSymbols === undefined) {
      return {
        problems: [
          `缺少 ${GOLDEN_PATH}：无法做公开面快照比对（fail-closed：缺失不等于放行）——` +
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
   * 校验当前入口快照集形状：必须含顶层入口且每个入口结构完整。
   *
   * @param entries 待校验的入口签名映射。
   * @returns 问题列表（空表示完整）。
   */
  private static entryShapeProblems(entries: Readonly<Record<string, EntrySignatures>>): string[] {
    const sources = Object.keys(entries);
    const problems: string[] = [];
    if (sources.length === 0) return ['公开入口签名为空，拒绝写入快照'];
    if (!Object.hasOwn(entries, PublicSurface.ENTRY)) {
      problems.push(`公开入口签名缺少 ${PublicSurface.ENTRY}`);
    }
    for (const source of sources) {
      if (!ApiSurfaceGate.isEntry(entries[source])) problems.push(`${source} 的签名不完整`);
    }
    return problems;
  }

  /**
   * 比较全部入口的导出与可达声明；缺失、多余入口和签名漂移都会报出。
   *
   * @param current 当前收集的全部入口签名。
   * @param previous golden 中记录的入口签名。
   * @returns 带入口前缀的问题列表（空表示完全一致）。
   */
  public static entrySetProblems(
    current: Readonly<Record<string, EntrySignatures>>,
    previous: Readonly<Record<string, EntrySignatures>>,
  ): string[] {
    const problems: string[] = [];
    const extraSources = Object.keys(previous)
      .filter((source) => !Object.hasOwn(current, source))
      .sort((a, b) => a.localeCompare(b, 'en'));
    for (const source of [...Object.keys(current), ...extraSources]) {
      const oldEntry = previous[source];
      const newEntry = current[source];
      if (newEntry === undefined) {
        problems.push(`签名快照包含已移除入口：${source}`);
        continue;
      }
      if (oldEntry === undefined) {
        problems.push(`签名快照缺少入口：${source}`);
        continue;
      }
      const comparison = ApiSurfaceGate.goldenProblems(
        Object.keys(newEntry.exports),
        Object.keys(oldEntry.exports),
      );
      const changes = [...comparison.problems, ...ApiSurfaceGate.signatureProblems(newEntry, oldEntry)];
      if (changes.length > 0) {
        problems.push(`${source}:`, ...changes.map((line) => `  ${line}`));
      }
    }
    return problems;
  }

  /**
   * 读取全部入口 golden 快照（缺失/坏 JSON/形状不对都转成问题列表，不抛裸异常）。
   *
   * @param path 快照路径。
   * @returns 入口签名映射或问题列表。
   */
  public readGolden(path: string): GoldenReadResult {
    try {
      const parsed: unknown = JSON.parse(this.readText(path));
      if (!ApiSurfaceGate.isRecord(parsed)) {
        return { problems: [`${path} 缺少对象形式的入口签名快照，请检查版本或按迁移说明更新`] };
      }
      const entries: Record<string, EntrySignatures> = {};
      for (const [source, value] of Object.entries(parsed)) {
        if (!ApiSurfaceGate.isEntry(value)) {
          return { problems: [`${path} 中 ${source} 不是有效的入口签名快照，请检查版本或按迁移说明更新`] };
        }
        entries[source] = value;
      }
      return { entries };
    } catch (error) {
      return { problems: [`读取 ${path} 失败：${error instanceof Error ? error.message : String(error)}`] };
    }
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private static isEntry(value: unknown): value is EntrySignatures {
    if (!ApiSurfaceGate.isRecord(value)) return false;
    const { exports, declarations } = value;
    if (!ApiSurfaceGate.isRecord(exports) || !ApiSurfaceGate.isRecord(declarations)) return false;
    return Object.keys(exports).length > 0 && Object.values(exports).every((binding) =>
      typeof binding === 'string' && /^(type|value) .+$/u.test(binding) &&
      Object.hasOwn(declarations, binding.slice(binding.indexOf(' ') + 1))) &&
      Object.values(declarations).every((lines) => Array.isArray(lines) && lines.length > 0 &&
        lines.every((line: unknown) => typeof line === 'string'));
  }

  /** 比较绑定与声明。保留重载顺序，只打印发生变化的行。 */
  public static signatureProblems(current: EntrySignatures, previous: EntrySignatures): string[] {
    const problems: string[] = [];
    for (const [name, binding] of Object.entries(current.exports)) {
      if (Object.hasOwn(previous.exports, name) && previous.exports[name] !== binding) {
        problems.push(`${name} 导出变化  - ${previous.exports[name]}  + ${binding}`);
      }
    }
    const oldTypes = new Map(Object.entries(previous.declarations));
    const newTypes = new Map(Object.entries(current.declarations));
    const types = new Set([...oldTypes.keys(), ...newTypes.keys()]);
    for (const name of types) {
      const before = oldTypes.get(name) ?? [];
      const after = newTypes.get(name) ?? [];
      if (before.length === after.length && before.every((line, i) => line === after[i])) continue;
      let start = 0;
      while (start < before.length && before[start] === after[start]) start++;
      let end = 0;
      while (end < Math.min(before.length, after.length) - start &&
          before[before.length - end - 1] === after[after.length - end - 1]) end++;
      problems.push(`${name} 公开声明变化`,
        ...before.slice(start, before.length - end).map((line) => `  - ${line}`),
        ...after.slice(start, after.length - end).map((line) => `  + ${line}`));
    }
    return problems;
  }

  /** 只允许登记的存量路径，移除时必须同步删掉对应登记，防止以后重新引入。 */
  public wildcardProblems(current: readonly string[]): string[] {
    try {
      const baseline: unknown = JSON.parse(this.readText(WILDCARDS_PATH));
      if (!Array.isArray(baseline) || !baseline.every((item: unknown) => typeof item === 'string' && item.length > 0)) {
        return ['api-wildcards.json 必须是通配导出路径数组'];
      }
      const remaining = new Set<string>(baseline);
      if (remaining.size !== baseline.length) return ['api-wildcards.json 有重复登记'];
      const problems: string[] = [];
      for (const entry of current) {
        if (!remaining.delete(entry)) problems.push(`禁止新增或重复通配导出，请改用具名导出 ${entry}`);
      }
      for (const entry of remaining) problems.push(`请从 api-wildcards.json 删除已退役的转发 ${entry}`);
      return problems;
    } catch (error) {
      return [`读取 api-wildcards.json 失败 ${error instanceof Error ? error.message : String(error)}`];
    }
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（不含 node 与脚本路径）。
   * @param surface 同一项目解析得到的符号、转发清单和各入口签名。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public run(
    argv: readonly string[],
    surface: Pick<PublicSurface, 'symbols' | 'wildcards' | 'entrySignatures'>,
  ): number {
    const wildcardProblems = this.wildcardProblems(surface.wildcards());
    if (wildcardProblems.length > 0) {
      process.stderr.write(wildcardProblems.join('\n') + '\n');
      return 1;
    }
    const exported = surface.symbols();
    console.log(`public symbols: ${exported.length}/${MAX_PUBLIC_SYMBOLS}`);
    console.log(exported.map((name) => `  - ${name}`).join('\n'));

    // 上限先行：任何写盘之前就必须过这一关（2026-11-08 审计 P0）。
    const cap = ApiSurfaceGate.capProblems(exported);
    if (cap.length > 0) {
      console.error(`\n${cap.join('\n')}`);
      return 1;
    }

    const update = argv.includes('--update-golden');
    if (!update && !argv.includes('--check')) return 0;
    const currentEntries = surface.entrySignatures();
    const shapeProblems = ApiSurfaceGate.entryShapeProblems(currentEntries);
    if (shapeProblems.length > 0) {
      process.stderr.write(`${shapeProblems.join('\n')}\n拒绝使用该快照\n`);
      return 1;
    }
    if (update) {
      this.writeText(GOLDEN_PATH, JSON.stringify(currentEntries, null, 2) + '\n');
      process.stdout.write(`\ngolden 快照已更新 ${GOLDEN_PATH}\n`);
      return 0;
    }

    const golden = this.readGolden(GOLDEN_PATH);
    if ('problems' in golden) {
      console.error(`\n${golden.problems.join('\n')}`);
      return 1;
    }
    const changes = ApiSurfaceGate.entrySetProblems(currentEntries, golden.entries);
    if (changes.length > 0) {
      process.stderr.write(`\n${changes.join('\n')}\n请核对兼容性，在 CHANGELOG 记录迁移步骤后显式更新快照。\n`);
      return 1;
    }
    const entrySignatures = Object.values(currentEntries);
    const symbolCount = entrySignatures.reduce((total, entry) => total + Object.keys(entry.exports).length, 0);
    const declarationCount = entrySignatures.reduce(
      (total, entry) => total + Object.keys(entry.declarations).length,
      0,
    );
    process.stdout.write(
      `golden 快照一致（${String(entrySignatures.length)} 入口，${String(symbolCount)} 符号，` +
        `${String(declarationCount)} 声明）\n`,
    );
    return 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const gate = new ApiSurfaceGate((path) => readFileSync(path, 'utf8'), writeFileSync);
  process.exitCode = gate.run(process.argv.slice(2), new PublicSurface(ROOT));
}
