// Reachability audit: build module graph from import specifiers, compute
// reachability from the declared public entries, and report orphans + fan-in.
//
// Numbers are reproducible: `node scripts/reachability.mjs .` (see AUDIT-2026-11).
//
// 2026-11-06（M9 接线审计）：旧实现只从 `src/index.ts` 起算，把 7 个公开子路径入口
// （tools/receipts/sandbox/governance/mcp/workbench/workbench-view）当成不可达——
// 于是「MCP 服务端已通电」「沙箱实现可构造」这些事实在数字上永远显示为死代码。
// 现同时产出两套口径：
//   - `reachable*` / `unreachable*`：历史口径（只看 src/index.ts），保持 m4 判据可对照；
//   - `*FromEntries`：正确口径（package.json exports 的全部显式子路径入口为根），
//     接线审计与 m9 判据使用这一套。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? '.');
const SRC = join(ROOT, 'src');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile() && p.endsWith('.ts') && !p.endsWith('.d.ts')) files.push(p);
  }
})(SRC);

const byPath = new Set(files);
const specRe = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
const dynRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

const edges = new Map(); // file -> Set<resolved>
const unresolved = [];
const lineCount = new Map();

for (const f of files) {
  const text = readFileSync(f, 'utf8');
  lineCount.set(f, text.split('\n').length);
  const set = new Set();
  for (const re of [specRe, dynRe]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const spec = m[1];
      if (!spec.startsWith('.')) continue;
      let target = resolve(dirname(f), spec);
      // strip .js -> .ts (NodeNext style), or add .ts
      const candidates = [];
      if (target.endsWith('.js')) candidates.push(target.slice(0, -3) + '.ts');
      candidates.push(target + '.ts', target, join(target, 'index.ts'));
      const hit = candidates.find((c) => byPath.has(c));
      if (hit) set.add(hit);
      else unresolved.push({ from: relative(ROOT, f), spec });
    }
  }
  edges.set(f, set);
}

// reverse edges
const rev = new Map(files.map((f) => [f, new Set()]));
for (const [f, set] of edges) for (const t of set) rev.get(t)?.add(f);

/** 公开入口：package.json exports 的显式键（跳过通配与 package.json），dist 目标映射回 src。 */
const entries = [];
const missingExportTargets = [];
for (const [specifier, value] of Object.entries(pkg.exports ?? {})) {
  if (specifier === './package.json' || specifier.includes('*')) continue;
  const target =
    typeof value === 'string'
      ? value
      : value && typeof value === 'object'
        ? (value.default ?? value.import ?? value.require)
        : undefined;
  if (typeof target !== 'string' || !target.startsWith('./dist/') || !target.endsWith('.js')) continue;
  const srcPath = join(SRC, target.slice('./dist/'.length).replace(/\.js$/, '.ts'));
  const source = relative(ROOT, srcPath).split('\\').join('/');
  if (!byPath.has(srcPath)) {
    missingExportTargets.push({ specifier, target, source });
    continue;
  }
  entries.push({ specifier, target, source });
}

/** 求从一组根可达的闭包。 */
const reach = (rootFiles) => {
  const seen = new Set(rootFiles);
  const stack = [...seen];
  while (stack.length) {
    const cur = stack.pop();
    for (const nxt of edges.get(cur) ?? []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        stack.push(nxt);
      }
    }
  }
  return seen;
}

const fromIndex = reach([join(SRC, 'index.ts')].filter((p) => byPath.has(p)));
const fromEntries = reach(entries.map((e) => join(ROOT, e.source)));

const sum = (arr) => arr.reduce((a, f) => a + (lineCount.get(f) ?? 0), 0);
const unreachableFrom = (seen) => files.filter((f) => !seen.has(f));

const indexUnreachable = unreachableFrom(fromIndex);
const entryUnreachable = unreachableFrom(fromEntries);

const entryInfo = entries.map((entry) => {
  const closure = reach([join(ROOT, entry.source)]);
  return {
    ...entry,
    reachableFiles: closure.size,
    reachableLines: sum([...closure]),
  };
});

const report = {
  root: ROOT,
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
    .filter((f) => (rev.get(f)?.size ?? 0) === 0)
    .map((f) => ({
      path: relative(ROOT, f).replace(/\\/g, '/'),
      lines: lineCount.get(f),
      reachable: fromIndex.has(f),
      reachableFromEntries: fromEntries.has(f),
    }))
    .sort((a, b) => b.lines - a.lines),
  unreachableTop: indexUnreachable
    .map((f) => ({
      path: relative(ROOT, f).replace(/\\/g, '/'),
      lines: lineCount.get(f),
      inbound: rev.get(f)?.size ?? 0,
    }))
    .sort((a, b) => b.lines - a.lines),
  unreachableFromEntriesTop: entryUnreachable
    .map((f) => ({
      path: relative(ROOT, f).replace(/\\/g, '/'),
      lines: lineCount.get(f),
      inbound: rev.get(f)?.size ?? 0,
    }))
    .sort((a, b) => b.lines - a.lines),
  // most-imported modules
  topFanIn: [...files]
    .map((f) => ({
      path: relative(ROOT, f).replace(/\\/g, '/'),
      lines: lineCount.get(f),
      inbound: rev.get(f)?.size ?? 0,
      outbound: edges.get(f)?.size ?? 0,
      reachable: fromIndex.has(f),
      reachableFromEntries: fromEntries.has(f),
    }))
    .sort((a, b) => b.inbound - a.inbound)
    .slice(0, 25),
};
mkdirSync(join(ROOT, '.audit'), { recursive: true });
writeFileSync(join(ROOT, '.audit', 'reach.json'), JSON.stringify(report, null, 2));
console.log(
  JSON.stringify(
    {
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
    },
    null,
    2,
  ),
);
console.log('\n== PUBLIC ENTRIES ==');
for (const e of entryInfo) {
  console.log(`${String(e.reachableLines).padStart(7)}  ${e.specifier.padEnd(22)} ${e.source}`);
}
console.log('\n== TOP UNREACHABLE (index-only baseline) ==');
for (const u of report.unreachableTop.slice(0, 40))
  console.log(String(u.lines).padStart(5), String(u.inbound).padStart(3), u.path);
console.log('\n== TOP UNREACHABLE (all declared entries) ==');
for (const u of report.unreachableFromEntriesTop.slice(0, 40))
  console.log(String(u.lines).padStart(5), String(u.inbound).padStart(3), u.path);
