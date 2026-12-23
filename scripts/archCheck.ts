/**
 * 架构机检（M12）：把「分层方向 + 无环 + 依赖快照」变成可执行红灯。
 *
 * 与 `boundary:check` 的分工：
 *  - boundary 管**源码文本规则**（import 写法、契约纯度、apps 引用）；
 *  - 本脚本管**图结构**：运行时依赖是否有环、跨层边是否落在声明例外里、
 *    文档里的依赖快照是否与代码一致。
 *
 * 口径：
 *  - 文件和模块都分别检查运行时图、合并类型引用的图，存量只能减少。
 *  - 层划分：contracts / protocols / kernel / entry（`src/` 根入口与兼容再导出）；
 *  - 层规则：
 *      contracts → 只允许 contracts；
 *      kernel    → contracts/kernel；protocols 仅组合根 `kernel/composition` 与 `kernel/bootstrap`；
 *      protocols → contracts/protocols + 公开 HostFacade/AgentPort 端口；不得指向 kernel 内部；
 *      entry     → 不限制（组合根/入口可依赖任意层）。
 *  - `docs/ARCHITECTURE.md` 的 `arch:report` 块由本脚本生成；`--update` 写入，缺省校验。
 *
 * 用法：`npm run arch:check` / `npm run arch:update`。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DependencyCycles } from './lib/dependencyCycles.ts';
import { ModuleDependencyMatrix } from './lib/moduleDependencyMatrix.ts';
import { SourceDependencies, type SourceDependency } from './lib/sourceDependencies.ts';
import { SourceGraph } from './lib/sourceGraph.ts';

const ROOT = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '.');
const UPDATE = process.argv.includes('--update');
const SRC = join(ROOT, 'src');
const DOC = join(ROOT, 'docs', 'ARCHITECTURE.md');
const START = '<!-- arch:report:start -->';
const END = '<!-- arch:report:end -->';

/** 分层归属（依赖图的层枚举）。 */
type LayerName = 'entry' | 'contracts' | 'foundation' | 'kernel' | 'protocols';

/** 每层统计行（文件数 / 行数 / 层内边 / 跨层边）。 */
interface LayerStat {
  /** 文件数。 */
  files: number;
  /** 行数。 */
  lines: number;
  /** 层内边数。 */
  internal: number;
  /** 跨层边数。 */
  outbound: number;
}

/** 分层顺序（报告行序与统计初始化共用）。 */
const LAYERS: readonly LayerName[] = ['entry', 'contracts', 'foundation', 'kernel', 'protocols'];

/**
 * 统一行尾再比较/写盘。
 *
 * 2026-11-08 CI 实锤：Windows 检出（core.autocrlf=true）会把整份文档换成 CRLF，而
 * `--update` 写入的 report 是 LF ⇒ 同一份快照在 Windows CI 上判「过期」、本地却绿。
 * 行尾不是快照语义的一部分，比较与写入都必须先归一。
 */
const normalizeEol = (text: string): string => text.replace(/\r\n/g, '\n');

// `.mjs` 也收（2026-12-11 CR P1-4）：worker 入口是独立进程宿主，但它的依赖边与行数
// 仍属仓库事实；漏扫会让「新增 .mjs 即可逃出依赖图」成为后门。
const files = SourceGraph.walkSources(SRC, { extensions: ['.ts', '.mjs'] });
if (files.length === 0) {
  // 空图会写出「零环零违规」的自洽快照，之后 arch:check 永远绿——必须在入口失败。
  console.error('arch:check 失败 —— src 下没有可扫描的源文件（路径/遍历回归？）');
  process.exit(1);
}

const byPath = new Set(files);
const scanner = new SourceDependencies(ROOT, byPath);
const lineCount = new Map<string, number>();
const dependencies: SourceDependency[] = [];
const edges = new Map<string, Set<string>>();
const allEdges = new Map<string, Set<string>>();
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  lineCount.set(file, text.split('\n').length);
  const targets = new Set<string>();
  const allTargets = new Set<string>();
  for (const edge of scanner.read(file, text)) {
    dependencies.push(edge);
    const target = resolve(ROOT, edge.to);
    if (!byPath.has(target)) continue;
    allTargets.add(target);
    if (edge.kind === 'runtime') targets.add(target);
  }
  edges.set(file, targets);
  allEdges.set(file, allTargets);
}

const paths = files.map(file => relative(ROOT, file).replaceAll('\\', '/'));
const matrix = new ModuleDependencyMatrix(paths, dependencies, scanner);
const coreConcreteViolations = matrix.coreViolations;
const baselineFile = join(ROOT, 'scripts/module-dependencies.baseline.txt');
const baseline = existsSync(baselineFile) ? normalizeEol(readFileSync(baselineFile, 'utf8')) : '';
const allowed = new Set(baseline.split('\n').filter(Boolean));
const additions = matrix.baseline.filter(key => !allowed.has(key));
const remaining = matrix.baseline.map(key => key + '\n').join('');

/** 层归属。 */
const layerOf = (file: string): LayerName => {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('src/contracts/')) return 'contracts';
  if (rel.startsWith('src/foundation/')) return 'foundation';
  if (rel.startsWith('src/protocols/')) return 'protocols';
  if (rel.startsWith('src/kernel/')) return 'kernel';
  return 'entry';
}

/** 跨层边是否合法（返回违规原因或 undefined）。 */
const violationOf = (from: string, to: string): string | undefined => {
  const fromLayer = layerOf(from);
  const toLayer = layerOf(to);
  if (fromLayer === 'entry' || fromLayer === toLayer) return undefined;
  const rel = relative(ROOT, from).replace(/\\/g, '/');
  if (fromLayer === 'contracts') return 'contracts 只能依赖 contracts（契约必须是依赖图的叶子）';
  if (fromLayer === 'foundation') return 'foundation 只能依赖 foundation（纯算法叶子，不碰 I/O/env/业务实现；ADR-001）';
  if (fromLayer === 'kernel' && toLayer === 'protocols') {
    const exception =
      rel.startsWith('src/kernel/composition/') || rel.startsWith('src/kernel/bootstrap/');
    return exception ? undefined : 'kernel → protocols 仅允许组合根（composition / bootstrap）';
  }
  if (fromLayer === 'protocols' && toLayer === 'kernel') {
    return 'protocols → kernel 内部路径已禁止：只经公开 HostFacade/AgentPort 端口';
  }
  if (fromLayer === 'protocols') return undefined; // contracts 是允许的依赖方向
  return undefined;
}

const cycles = DependencyCycles.components(edges);
const combinedCycles = DependencyCycles.components(allEdges);
const violations: string[] = [];
for (const { from, to, kind } of dependencies) {
  // foundation 的纯算法沿用 contracts 的类型，不引入运行时实现。
  if (kind === 'type' && from.startsWith('src/foundation/') && to.startsWith('src/contracts/')) continue;
  const violation = violationOf(resolve(ROOT, from), resolve(ROOT, to));
  if (violation) violations.push(`${kind} ${from} → ${to}：${violation}`);
}

const layerStats: Record<LayerName, LayerStat> = {
  entry: { files: 0, lines: 0, internal: 0, outbound: 0 },
  contracts: { files: 0, lines: 0, internal: 0, outbound: 0 },
  foundation: { files: 0, lines: 0, internal: 0, outbound: 0 },
  kernel: { files: 0, lines: 0, internal: 0, outbound: 0 },
  protocols: { files: 0, lines: 0, internal: 0, outbound: 0 },
};
const topFanIn = new Map<string, number>(files.map((file) => [file, 0]));
for (const file of files) {
  const stat = layerStats[layerOf(file)];
  stat.files += 1;
  stat.lines += lineCount.get(file) ?? 0;
}
for (const [from, targets] of edges) {
  const fromLayer = layerOf(from);
  for (const to of targets) {
    topFanIn.set(to, (topFanIn.get(to) ?? 0) + 1);
    if (fromLayer === layerOf(to)) layerStats[fromLayer].internal += 1;
    else layerStats[fromLayer].outbound += 1;
  }
}

const entrypoints = [...byPath]
  .filter((file) => relative(ROOT, file).replace(/\\/g, '/').match(/^src\/[^/]+\.ts$/))
  .map((file) => relative(ROOT, file).replace(/\\/g, '/'))
  .sort();

const fanInTop = [...topFanIn.entries()]
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  .slice(0, 10)
  .map(([file, count]) => `| \`${relative(ROOT, file).replace(/\\/g, '/')}\` | ${String(count)} |`);

const report = [
  START,
  '<!-- 本块由 `npm run arch:update` 生成；`npm run arch:check` 校验，勿手改。 -->',
  '',
  '## 依赖图快照（机检）',
  '',
  '| 层 | 文件 | 行 | 层内边 | 跨层边 |',
  '| -- | ---- | -- | ----- | ------ |',
  ...LAYERS.map((layer) => {
    const stat = layerStats[layer];
    return `| ${layer} | ${String(stat.files)} | ${stat.lines.toLocaleString('en-US')} | ${String(stat.internal)} | ${String(stat.outbound)} |`;
  }),
  '',
  `- 运行时依赖环：**${String(cycles.length)}**（Tarjan SCC，` + '`import type` 不计）',
  `- 文件依赖环（含类型）：**${String(combinedCycles.length)}**`,
  `- 跨层违规：**${String(violations.length)}**`,
  `- runtime-core 具体依赖：**${String(coreConcreteViolations.length)}**（含 \`import type\`；阶段4-d-7 / M3 硬门禁）`,
  `- 公开入口/根文件（\`src/*.ts\`，${String(entrypoints.length)} 个）：${entrypoints.map((entry) => `\`${entry}\``).join(' · ')}`,
  '',
  ...matrix.report(),
  '',
  '### 高扇入模块 Top 10',
  '',
  '| 模块 | 入边 |',
  '| ---- | ---- |',
  ...fanInTop,
  END,
].join('\n');

if (cycles.length > 0) {
  console.error(`arch:check 失败 —— ${String(cycles.length)} 个运行时依赖环：`);
  for (const cycle of cycles) {
    console.error(`  - ${cycle.map((file) => relative(ROOT, file).replace(/\\/g, '/')).join(' → ')}`);
  }
}
if (combinedCycles.length > 0) {
  console.error(`arch:check 失败 —— ${combinedCycles.length} 个文件依赖环（含类型）：`);
  for (const group of combinedCycles) {
    console.error('  - ' + group.map(file => relative(ROOT, file).replaceAll('\\', '/')).sort().join('、'));
  }
}
if (violations.length > 0) {
  console.error(`arch:check 失败 —— ${String(violations.length)} 处跨层违规：`);
  for (const violation of violations) console.error(`  - ${violation}`);
}
if (coreConcreteViolations.length > 0) {
  console.error(`arch:check 失败 —— ${String(coreConcreteViolations.length)} 处 runtime-core 具体依赖：`);
  for (const violation of coreConcreteViolations) console.error(`  - ${violation}`);
}

if (matrix.violations.length || additions.length) {
  console.error(`arch:check 失败 —— 模块归属错误 ${matrix.violations.length} 处，新增模块违规 ${additions.length} 处`);
  for (const error of matrix.violations) console.error('  - ' + error);
  for (const key of additions) console.error('  + ' + key);
}
const blocked = cycles.length + combinedCycles.length + violations.length + coreConcreteViolations.length + matrix.violations.length + additions.length > 0;
if (blocked) {
  if (UPDATE) console.error('arch:check 失败 —— 存在新增违规，拒绝更新快照或扩大存量');
  process.exit(1);
}
if (!UPDATE && baseline !== remaining) {
  console.error('arch:check 失败 —— 模块存量已变化，运行 npm run arch:update 移除已修复的边');
  process.exit(1);
}

let docText;
try {
  docText = readFileSync(DOC, 'utf8');
} catch {
  console.error(`arch:check 失败 —— 缺少 docs/ARCHITECTURE.md（先运行 npm run arch:update 生成）`);
  process.exit(1);
}
const startAt = docText.indexOf(START);
const endAt = docText.indexOf(END);
if (startAt < 0 || endAt < 0) {
  console.error('arch:check 失败 —— docs/ARCHITECTURE.md 缺少 arch:report 标记块');
  process.exit(1);
}
const currentBlock = docText.slice(startAt, endAt + END.length);
if (UPDATE) {
  // 新增边已经拒绝，更新只能撤销历史许可。
  if (baseline !== remaining) writeFileSync(baselineFile, remaining, 'utf8');
  writeFileSync(
    DOC,
    normalizeEol(docText.slice(0, startAt) + report + docText.slice(endAt + END.length)),
    'utf8',
  );
  console.log(`[arch:check] 已更新 docs/ARCHITECTURE.md 快照（${String(files.length)} 文件）`);
} else if (normalizeEol(currentBlock) !== normalizeEol(report)) {
  console.error('arch:check 失败 —— docs/ARCHITECTURE.md 的依赖快照已过期（运行 npm run arch:update）');
  process.exit(1);
}

console.log(
  `[arch:check] OK —— ${String(files.length)} 文件 / 运行时环 0 / 含类型文件环 0 / 跨层违规 0 / core 具体依赖 0 / 模块新增违规 0 / 快照一致（入口 ${String(entrypoints.length)} 个）`,
);
