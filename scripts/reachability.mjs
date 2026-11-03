// Reachability audit: build module graph from import specifiers, compute
// reachability from src/index.ts, and report orphans + fan-in.
// Numbers are reproducible: `node scripts/reachability.mjs .` (see AUDIT-2026-11).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const ROOT = resolve(process.argv[2] ?? '.');
const SRC = join(ROOT, 'src');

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

// reachability from entry
const entries = [join(SRC, 'index.ts')].filter((p) => byPath.has(p));
const seen = new Set(entries);
const stack = [...entries];
while (stack.length) {
  const cur = stack.pop();
  for (const nxt of edges.get(cur) ?? []) {
    if (!seen.has(nxt)) { seen.add(nxt); stack.push(nxt); }
  }
}

const unreachable = files.filter((f) => !seen.has(f));
const sum = (arr) => arr.reduce((a, f) => a + (lineCount.get(f) ?? 0), 0);

const report = {
  root: ROOT,
  totalFiles: files.length,
  totalLines: sum(files),
  reachableFiles: seen.size,
  reachableLines: sum([...seen]),
  unreachableFiles: unreachable.length,
  unreachableLines: sum(unreachable),
  unresolvedSpecifiers: unresolved.length,
  // files with zero importers (any direction) - true leaves nobody imports
  zeroInbound: files.filter((f) => (rev.get(f)?.size ?? 0) === 0).map((f) => ({
    path: relative(ROOT, f).replace(/\\/g, '/'),
    lines: lineCount.get(f),
    reachable: seen.has(f),
  })).sort((a, b) => b.lines - a.lines),
  unreachableTop: unreachable.map((f) => ({
    path: relative(ROOT, f).replace(/\\/g, '/'),
    lines: lineCount.get(f),
    inbound: rev.get(f)?.size ?? 0,
  })).sort((a, b) => b.lines - a.lines),
  // most-imported modules
  topFanIn: [...files].map((f) => ({
    path: relative(ROOT, f).replace(/\\/g, '/'),
    lines: lineCount.get(f),
    inbound: rev.get(f)?.size ?? 0,
    outbound: edges.get(f)?.size ?? 0,
    reachable: seen.has(f),
  })).sort((a, b) => b.inbound - a.inbound).slice(0, 25),
};
mkdirSync(join(ROOT, '.audit'), { recursive: true });
writeFileSync(join(ROOT, '.audit', 'reach.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  totalFiles: report.totalFiles, totalLines: report.totalLines,
  reachableFiles: report.reachableFiles, reachableLines: report.reachableLines,
  unreachableFiles: report.unreachableFiles, unreachableLines: report.unreachableLines,
  unresolved: report.unresolvedSpecifiers,
}, null, 2));
console.log('\n== TOP UNREACHABLE ==');
for (const u of report.unreachableTop.slice(0, 40)) console.log(String(u.lines).padStart(5), String(u.inbound).padStart(3), u.path);
