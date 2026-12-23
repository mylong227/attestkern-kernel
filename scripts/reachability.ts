/**
 * 可达性审计：从 import specifier 构建模块图，按声明的公开入口计算可达闭包，
 * 报告孤儿文件与扇入。
 *
 * 数字可复现：`node scripts/reachability.ts .`（见 docs/WIRING.md）。
 *
 * 2026-11-06（M9 接线审计）：旧实现只从 `src/index.ts` 起算，把 7 个公开子路径入口
 * （tools/receipts/sandbox/governance/mcp/workbench/workbench-view）当成不可达——
 * 于是「MCP 服务端已通电」「沙箱实现可构造」这些事实在数字上永远显示为死代码。
 * 现同时产出两套口径：
 *   - `reachable*` / `unreachable*`：历史口径（只看 src/index.ts），保持 m4 判据可对照；
 *   - `*FromEntries`：正确口径（package.json exports 的全部显式子路径入口为根），
 *     接线审计与 m9 判据使用这一套。
 *
 * 2026-11-08 审计 P0：`wiring:check` / `plan:check` 过去靠 **spawn 本脚本 + 读
 * `.audit/reach.json`** 取数；在禁止命名管道的沙箱里 spawn 直接 EPERM，门禁变红且
 * 原因不可见（captured stdio 需要管道）。现把纯计算收进 `ReachabilityAudit.build(root)`，
 * 两个门禁改为 in-process 调用；`.audit/reach.json` 只由 CLI 的 `--write` 显式落盘，
 * **不再有读者**，路径只在本文件定义一次。
 *
 * 用法：
 *   node scripts/reachability.ts .            # 打印摘要与 Top 表（不写盘）
 *   node scripts/reachability.ts . --write    # 额外写 .audit/reach.json（显式要求才写）
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 一个公开入口（package.json exports 的显式键）。 */
export interface PublicEntry {
  /** 导出子路径（`./tools` 等）。 */
  readonly specifier: string;
  /** dist 目标（`./dist/tools.js`）。 */
  readonly target: string;
  /** 对应的 src 源文件（相对项目根，正斜杠）。 */
  readonly source: string;
}

/** exports 声明了但源码不存在的目标（接线缺口）。 */
export interface MissingExportTarget {
  /** 导出子路径。 */
  readonly specifier: string;
  /** dist 目标。 */
  readonly target: string;
  /** 期望的源文件（相对项目根）。 */
  readonly source: string;
}

/** 未解析的相对 specifier（模块图不完整）。 */
export interface UnresolvedSpecifier {
  /** 引用方（相对项目根）。 */
  readonly from: string;
  /** 原始 specifier。 */
  readonly spec: string;
}

/** 入口统计行（入口 + 可达闭包规模）。 */
export interface EntryReachRow extends PublicEntry {
  /** 闭包内文件数。 */
  readonly reachableFiles: number;
  /** 闭包内行数。 */
  readonly reachableLines: number;
}

/** 零入边行（没有任何模块 import 它）。 */
export interface ZeroInboundRow {
  /** 相对项目根路径。 */
  readonly path: string;
  /** 行数。 */
  readonly lines: number;
  /** 是否从 `src/index.ts` 可达。 */
  readonly reachable: boolean;
  /** 是否从全部声明入口可达。 */
  readonly reachableFromEntries: boolean;
}

/** 不可达行（路径 + 行数 + 入边数）。 */
export interface UnreachableRow {
  /** 相对项目根路径。 */
  readonly path: string;
  /** 行数。 */
  readonly lines: number;
  /** 入边数。 */
  readonly inbound: number;
}

/** 扇入 Top 行（入边/出边 + 两种口径的可达性）。 */
export interface FanInRow {
  /** 相对项目根路径。 */
  readonly path: string;
  /** 行数。 */
  readonly lines: number;
  /** 入边数。 */
  readonly inbound: number;
  /** 出边数。 */
  readonly outbound: number;
  /** 是否从 `src/index.ts` 可达。 */
  readonly reachable: boolean;
  /** 是否从全部声明入口可达。 */
  readonly reachableFromEntries: boolean;
}

/** 可达性报告（字段与历史 `.audit/reach.json` 完全一致）。 */
export interface ReachabilityReport {
  /** 项目根绝对路径。 */
  readonly root: string;
  /** 扫描文件数。 */
  readonly totalFiles: number;
  /** 扫描行数。 */
  readonly totalLines: number;
  /** 历史口径：从 `src/index.ts` 可达文件数。 */
  readonly reachableFiles: number;
  /** 历史口径：可达行数。 */
  readonly reachableLines: number;
  /** 历史口径：不可达文件数。 */
  readonly unreachableFiles: number;
  /** 历史口径：不可达行数。 */
  readonly unreachableLines: number;
  /** 全部显式公开入口。 */
  readonly entries: readonly EntryReachRow[];
  /** exports 声明但源码缺失的入口。 */
  readonly missingExportTargets: readonly MissingExportTarget[];
  /** 正确口径：全部入口可达文件数。 */
  readonly reachableFromEntriesFiles: number;
  /** 正确口径：可达行数。 */
  readonly reachableFromEntriesLines: number;
  /** 正确口径：不可达文件数。 */
  readonly unreachableFromEntriesFiles: number;
  /** 正确口径：不可达行数。 */
  readonly unreachableFromEntriesLines: number;
  /** 未解析 specifier 数。 */
  readonly unresolvedSpecifiers: number;
  /** 零入边文件（按行数降序）。 */
  readonly zeroInbound: readonly ZeroInboundRow[];
  /** 历史口径不可达 Top（按行数降序）。 */
  readonly unreachableTop: readonly UnreachableRow[];
  /** 正确口径不可达 Top（按行数降序）。 */
  readonly unreachableFromEntriesTop: readonly UnreachableRow[];
  /** 扇入 Top 25。 */
  readonly topFanIn: readonly FanInRow[];
}

/** CLI 摘要（stdout 第一段 JSON）。 */
export interface ReachabilitySummary {
  /** 扫描文件数。 */
  readonly totalFiles: number;
  /** 扫描行数。 */
  readonly totalLines: number;
  /** 历史口径行数汇总。 */
  readonly indexOnly: { readonly reachableLines: number; readonly unreachableLines: number };
  /** 公开入口数。 */
  readonly entries: number;
  /** 正确口径汇总。 */
  readonly fromEntries: {
    readonly reachableLines: number;
    readonly unreachableFiles: number;
    readonly unreachableLines: number;
  };
  /** 未解析 specifier 数。 */
  readonly unresolved: number;
  /** 缺失 exports 目标数。 */
  readonly missingExportTargets: number;
}

export class ReachabilityAudit {
  /** 审计快照路径（相对项目根）：唯一写入点 = CLI `--write`，无读者。 */
  static REPORT_PATH = join('.audit', 'reach.json');

  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ReachabilityAudit 是纯静态类，禁止实例化');
  }

  /**
   * 构建可达性报告（纯计算，不写盘、不 spawn）。
   *
   * @param root 项目根（含 `package.json` 与 `src/`）。
   * @returns 报告对象；字段与历史 `.audit/reach.json` 完全一致。
   */
  public static build(root: string): ReachabilityReport {
    const projectRoot = resolve(root);
    const pkgPath = join(projectRoot, 'package.json');
    const srcDir = join(projectRoot, 'src');
    if (!existsSync(pkgPath)) throw new Error(`缺少 ${pkgPath}`);
    if (!existsSync(srcDir)) throw new Error(`缺少 ${srcDir}`);
    const pkg: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));

    // `.mjs` 也收（2026-12-11 CR P1-4）：worker 入口没有静态导入者，但它是真实运行路径，
    // 必须进入可达性图（零入边由 WIRING.md 逐条落账，而不是靠「不被扫描」消失）。
    const files = SourceGraph.walkSources(srcDir, { extensions: ['.ts', '.mjs'] });
    const byPath = new Set(files);
    const edges = new Map<string, Set<string>>(); // file -> Set<resolved>
    const unresolved: UnresolvedSpecifier[] = [];
    const lineCount = new Map<string, number>();

    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      lineCount.set(file, text.split('\n').length);
      const set = new Set<string>();
      for (const spec of SourceGraph.importSpecifiers(text)) {
        if (!spec.startsWith('.')) continue;
        const hit = SourceGraph.resolveSpecifier(file, spec, byPath);
        if (hit !== undefined) set.add(hit);
        else {
          // 默认文案通过 ESM 引入。检查资源文件本身，保持源码图只统计代码。
          const asset = resolve(dirname(file), spec);
          if (spec.endsWith('.json') && dirname(asset) === join(projectRoot, 'defaults') &&
              statSync(asset, { throwIfNoEntry: false })?.isFile()) continue;
          unresolved.push({ from: relative(projectRoot, file), spec });
        }
      }
      edges.set(file, set);
    }

    // reverse edges
    const rev = new Map<string, Set<string>>(files.map((file) => [file, new Set<string>()]));
    for (const [from, targets] of edges) {
      for (const target of targets) rev.get(target)?.add(from);
    }

    /** 公开入口：package.json exports 的显式键（跳过通配与 package.json），dist 目标映射回 src。 */
    const entries: PublicEntry[] = [];
    const missingExportTargets: MissingExportTarget[] = [];
    for (const [specifier, value] of ReachabilityAudit.exportsEntriesOf(pkg)) {
      if (specifier === './package.json' || specifier.includes('*')) continue;
      const target =
        typeof value === 'string'
          ? value
          : (() => {
            if (!(value && typeof value === 'object')) return undefined;
            const entry = value as { default?: string; import?: string; require?: string };
            return entry.default ?? entry.import ?? entry.require;
          })();
      if (typeof target !== 'string' || !target.startsWith('./dist/') || !target.endsWith('.js')) continue;
      const srcPath = join(srcDir, target.slice('./dist/'.length).replace(/\.js$/, '.ts'));
      const source = relative(projectRoot, srcPath).split('\\').join('/');
      if (!byPath.has(srcPath)) {
        missingExportTargets.push({ specifier, target, source });
        continue;
      }
      entries.push({ specifier, target, source });
    }

    const fromIndex = ReachabilityAudit.reach([join(srcDir, 'index.ts')].filter((p) => byPath.has(p)), edges);
    const fromEntries = ReachabilityAudit.reach(entries.map((entry) => join(projectRoot, entry.source)), edges);

    const sum = (targets: readonly string[]): number =>
      targets.reduce((total, file) => total + (lineCount.get(file) ?? 0), 0);
    const unreachableFrom = (seen: ReadonlySet<string>): string[] => files.filter((file) => !seen.has(file));

    const indexUnreachable = unreachableFrom(fromIndex);
    const entryUnreachable = unreachableFrom(fromEntries);

    const entryInfo: EntryReachRow[] = entries.map((entry) => {
      const closure = ReachabilityAudit.reach([join(projectRoot, entry.source)], edges);
      return {
        ...entry,
        reachableFiles: closure.size,
        reachableLines: sum([...closure]),
      };
    });

    return {
      root: projectRoot,
      totalFiles: files.length,
      totalLines: sum(files),
      // 历史口径（src/index.ts 单根）：m4 判据沿用，保留可对照的基线数字。
      reachableFiles: fromIndex.size,
      reachableLines: sum([...fromIndex]),
      unreachableFiles: indexUnreachable.length,
      unreachableLines: sum(indexUnreachable),
      // 正确口径（全部显式公开入口）：接线审计与 m9 判据使用。
      entries: entryInfo,
      missingExportTargets,
      reachableFromEntriesFiles: fromEntries.size,
      reachableFromEntriesLines: sum([...fromEntries]),
      unreachableFromEntriesFiles: entryUnreachable.length,
      unreachableFromEntriesLines: sum(entryUnreachable),
      unresolvedSpecifiers: unresolved.length,
      // files with zero importers (any direction) - true leaves nobody imports
      zeroInbound: files
        .filter((file) => (rev.get(file)?.size ?? 0) === 0)
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file) ?? 0,
          reachable: fromIndex.has(file),
          reachableFromEntries: fromEntries.has(file),
        }))
        .sort((a, b) => b.lines - a.lines),
      unreachableTop: indexUnreachable
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file) ?? 0,
          inbound: rev.get(file)?.size ?? 0,
        }))
        .sort((a, b) => b.lines - a.lines),
      unreachableFromEntriesTop: entryUnreachable
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file) ?? 0,
          inbound: rev.get(file)?.size ?? 0,
        }))
        .sort((a, b) => b.lines - a.lines),
      // most-imported modules
      topFanIn: [...files]
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file) ?? 0,
          inbound: rev.get(file)?.size ?? 0,
          outbound: edges.get(file)?.size ?? 0,
          reachable: fromIndex.has(file),
          reachableFromEntries: fromEntries.has(file),
        }))
        .sort((a, b) => b.inbound - a.inbound)
        .slice(0, 25),
    };
  }

  /**
   * 读取 package.json 的 exports 条目（非对象 = 空表；形状由各分支自行收窄）。
   *
   * @param pkg 已解析的 package.json（不可信形状）。
   * @returns `[specifier, value]` 列表。
   */
  private static exportsEntriesOf(pkg: unknown): readonly (readonly [string, unknown])[] {
    if (typeof pkg !== 'object' || pkg === null || !('exports' in pkg)) return [];
    const exportsField = pkg.exports;
    if (typeof exportsField !== 'object' || exportsField === null) return [];
    return Object.entries(exportsField);
  }

  /**
   * 从一组根求可达闭包。
   *
   * @param rootFiles 根文件（绝对路径）。
   * @param edges 模块图邻接表。
   * @returns 可达文件集合。
   */
  public static reach(
    rootFiles: readonly string[],
    edges: ReadonlyMap<string, ReadonlySet<string>>,
  ): Set<string> {
    const seen = new Set(rootFiles);
    const stack = [...seen];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) break;
      for (const next of edges.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return seen;
  }

  /**
   * CLI 摘要对象（stdout 第一段 JSON，保持历史字段）。
   *
   * @param report `build` 的返回值。
   * @returns 摘要。
   */
  public static summary(report: ReachabilityReport): ReachabilitySummary {
    return {
      totalFiles: report.totalFiles,
      totalLines: report.totalLines,
      indexOnly: { reachableLines: report.reachableLines, unreachableLines: report.unreachableLines },
      entries: report.entries.length,
      fromEntries: {
        reachableLines: report.reachableFromEntriesLines,
        unreachableFiles: report.unreachableFromEntriesFiles,
        unreachableLines: report.unreachableFromEntriesLines,
      },
      unresolved: report.unresolvedSpecifiers,
      missingExportTargets: report.missingExportTargets.length,
    };
  }

  /**
   * 把报告渲染成 CLI 文本（摘要 + 入口表 + Top 不可达表）。
   *
   * @param report `build` 的返回值。
   * @returns 待打印文本。
   */
  public static render(report: ReachabilityReport): string {
    const lines = [JSON.stringify(ReachabilityAudit.summary(report), null, 2), '', '== PUBLIC ENTRIES =='];
    for (const entry of report.entries) {
      lines.push(`${String(entry.reachableLines).padStart(7)}  ${entry.specifier.padEnd(22)} ${entry.source}`);
    }
    lines.push('', '== TOP UNREACHABLE (index-only baseline) ==');
    for (const item of report.unreachableTop.slice(0, 40)) {
      lines.push(`${String(item.lines).padStart(5)} ${String(item.inbound).padStart(3)} ${item.path}`);
    }
    lines.push('', '== TOP UNREACHABLE (all declared entries) ==');
    for (const item of report.unreachableFromEntriesTop.slice(0, 40)) {
      lines.push(`${String(item.lines).padStart(5)} ${String(item.inbound).padStart(3)} ${item.path}`);
    }
    return lines.join('\n');
  }

  /**
   * 显式写审计快照（只有 CLI `--write` 调用；门禁不再读它）。
   *
   * @param root 项目根。
   * @param report `build` 的返回值。
   * @returns 写入的绝对路径。
   */
  public static write(root: string, report: ReachabilityReport): string {
    const target = join(resolve(root), ReachabilityAudit.REPORT_PATH);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(report, null, 2));
    return target;
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（不含 node 与脚本路径）。
   * @returns 退出码（0 成功 / 1 输入缺失或报告失败）。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    const shouldWrite = argv.includes('--write');
    if (!existsSync(join(root, 'package.json')) || !existsSync(join(root, 'src'))) {
      console.error(`reachability 失败 —— ${root} 不是含 package.json 与 src/ 的项目根`);
      return 1;
    }
    let report: ReachabilityReport;
    try {
      report = ReachabilityAudit.build(root);
    } catch (error) {
      console.error(`reachability 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    console.log(ReachabilityAudit.render(report));
    if (shouldWrite) ReachabilityAudit.write(root, report);
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/reachability.ts` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ReachabilityAudit.isMain()) {
  process.exit(ReachabilityAudit.run(process.argv.slice(2)));
}
