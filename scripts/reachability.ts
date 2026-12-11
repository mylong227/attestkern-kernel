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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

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
   * @param {string} root 项目根（含 `package.json` 与 `src/`）。
   * @returns {object} 报告对象；字段与历史 `.audit/reach.json` 完全一致。
   */
  static build(root) {
    const projectRoot = resolve(root);
    const pkgPath = join(projectRoot, 'package.json');
    const srcDir = join(projectRoot, 'src');
    if (!existsSync(pkgPath)) throw new Error(`缺少 ${pkgPath}`);
    if (!existsSync(srcDir)) throw new Error(`缺少 ${srcDir}`);
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

    // `.mjs` 也收（2026-12-11 CR P1-4）：worker 入口没有静态导入者，但它是真实运行路径，
    // 必须进入可达性图（零入边由 WIRING.md 逐条落账，而不是靠「不被扫描」消失）。
    const files = SourceGraph.walkSources(srcDir, { extensions: ['.ts', '.mjs'] });
    const byPath = new Set(files);
    const edges = new Map(); // file -> Set<resolved>
    const unresolved = [];
    const lineCount = new Map();

    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      lineCount.set(file, text.split('\n').length);
      const set = new Set();
      for (const spec of SourceGraph.importSpecifiers(text)) {
        if (!spec.startsWith('.')) continue;
        const hit = SourceGraph.resolveSpecifier(file, spec, byPath);
        if (hit !== undefined) set.add(hit);
        else unresolved.push({ from: relative(projectRoot, file), spec });
      }
      edges.set(file, set);
    }

    // reverse edges
    const rev = new Map(files.map((file) => [file, new Set()]));
    for (const [from, targets] of edges) {
      for (const target of targets) rev.get(target)?.add(from);
    }

    /** 公开入口：package.json exports 的显式键（跳过通配与 package.json），dist 目标映射回 src。 */
    const entries = [];
    const missingExportTargets = [];
    for (const [specifier, value] of Object.entries(pkg.exports ?? {})) {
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

    const sum = (targets) => targets.reduce((total, file) => total + (lineCount.get(file) ?? 0), 0);
    const unreachableFrom = (seen) => files.filter((file) => !seen.has(file));

    const indexUnreachable = unreachableFrom(fromIndex);
    const entryUnreachable = unreachableFrom(fromEntries);

    const entryInfo = entries.map((entry) => {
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
          lines: lineCount.get(file),
          reachable: fromIndex.has(file),
          reachableFromEntries: fromEntries.has(file),
        }))
        .sort((a, b) => b.lines - a.lines),
      unreachableTop: indexUnreachable
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file),
          inbound: rev.get(file)?.size ?? 0,
        }))
        .sort((a, b) => b.lines - a.lines),
      unreachableFromEntriesTop: entryUnreachable
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file),
          inbound: rev.get(file)?.size ?? 0,
        }))
        .sort((a, b) => b.lines - a.lines),
      // most-imported modules
      topFanIn: [...files]
        .map((file) => ({
          path: relative(projectRoot, file).replace(/\\/g, '/'),
          lines: lineCount.get(file),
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
   * 从一组根求可达闭包。
   *
   * @param {string[]} rootFiles 根文件（绝对路径）。
   * @param {Map<string, Set<string>>} edges 模块图邻接表。
   * @returns {Set<string>} 可达文件集合。
   */
  static reach(rootFiles, edges) {
    const seen = new Set(rootFiles);
    const stack = [...seen];
    while (stack.length > 0) {
      const current = stack.pop();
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
   * @param {object} report `build` 的返回值。
   * @returns {object} 摘要。
   */
  static summary(report) {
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
   * @param {object} report `build` 的返回值。
   * @returns {string} 待打印文本。
   */
  static render(report) {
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
   * @param {string} root 项目根。
   * @param {object} report `build` 的返回值。
   * @returns {string} 写入的绝对路径。
   */
  static write(root, report) {
    const target = join(resolve(root), ReachabilityAudit.REPORT_PATH);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(report, null, 2));
    return target;
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {number} 退出码（0 成功 / 1 输入缺失或报告失败）。
   */
  static run(argv) {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    const shouldWrite = argv.includes('--write');
    if (!existsSync(join(root, 'package.json')) || !existsSync(join(root, 'src'))) {
      console.error(`reachability 失败 —— ${root} 不是含 package.json 与 src/ 的项目根`);
      return 1;
    }
    let report;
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
