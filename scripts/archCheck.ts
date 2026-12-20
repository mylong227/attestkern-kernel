/**
 * 架构机检（M12）：把「分层方向 + 无环 + 依赖快照」变成可执行红灯。
 *
 * 与 `boundary:check` 的分工：
 *  - boundary 管**源码文本规则**（import 写法、契约纯度、apps 引用）；
 *  - 本脚本管**图结构**：运行时依赖是否有环、跨层边是否落在声明例外里、
 *    文档里的依赖快照是否与代码一致。
 *
 * 口径：
 *  - 只统计**运行时**边（`import type` / `export type` 不产生运行时依赖，忽略）；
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
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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
const lineCount = new Map(files.map((file) => [file, readFileSync(file, 'utf8').split('\n').length]));

/** 去掉注释与 `import type` / `export type`（类型依赖不进入运行时图）。 */
const runtimeSource = (text: string): string => {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*(?:import|export)\s+type\b[^;]*;?/gm, '');
}

const edges = new Map<string, Set<string>>();
for (const file of files) {
  const text = runtimeSource(readFileSync(file, 'utf8'));
  const targets = new Set<string>();
  for (const spec of SourceGraph.importSpecifiers(text)) {
    if (!spec.startsWith('.')) continue;
    const resolved = SourceGraph.resolveSpecifier(file, spec, byPath);
    if (resolved !== undefined) targets.add(resolved);
  }
  edges.set(file, targets);
}

/**
 * runtime-core 具体依赖硬门禁（阶段4-d-7 / M3，ADR-007）：
 * `src/kernel/core/**` 的所有静态 import（含 `import type`）目标若落在
 * `src/kernel/{config,security,context,receipts,adapters,governance,skill,retrieval,native,supervisor,observability}/**`
 * 即红；允许 `src/contracts/**` 与 `src/foundation/**`（含 util 层）。
 * 与层图不同，此处刻意计入 `import type`——类型穿透同样是边界泄漏（M3 白名单透明）。
 */
const CORE_IMPL_DOMAINS = new Set([
  'config', 'security', 'context', 'receipts', 'adapters',
  'governance', 'skill', 'retrieval', 'native', 'supervisor', 'observability',
]);
const coreConcreteViolations: string[] = [];
for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  if (!rel.startsWith('src/kernel/core/')) continue;
  const text = readFileSync(file, 'utf8');
  for (const spec of SourceGraph.importSpecifiers(text)) {
    if (!spec.startsWith('.')) continue;
    const resolved = SourceGraph.resolveSpecifier(file, spec, byPath);
    // fail-closed：解析不到也按 spec 文本判目录（新增文件的 import 不得借「未解析」逃过门禁）
    const targetRel = resolved === undefined
      ? relative(ROOT, resolve(dirname(file), spec)).replace(/\\/g, '/')
      : relative(ROOT, resolved).replace(/\\/g, '/');
    const match = /^src\/kernel\/([^/]+)\//.exec(targetRel);
    if (match !== null && CORE_IMPL_DOMAINS.has(match[1] ?? '')) {
      coreConcreteViolations.push(`${rel} → ${targetRel}：core 不得 import 具体实现目录（阶段4-d-7 / M3，ADR-007）`);
    }
  }
}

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

// Tarjan SCC（运行时图）
let index = 0;
const stack: string[] = [];
const onStack = new Set<string>();
const indices = new Map<string, number>();
const lows = new Map<string, number>();
const cycles: string[][] = [];
/** 读取已写入的 Tarjan 索引（未写入即图遍历回归，fail-closed）。 */
const indexOf = (node: string): number => {
  const value = indices.get(node);
  if (value === undefined) throw new Error(`Tarjan index 未初始化：${node}`);
  return value;
};
/** 读取已写入的 Tarjan low-link（未写入即图遍历回归，fail-closed）。 */
const lowOf = (node: string): number => {
  const value = lows.get(node);
  if (value === undefined) throw new Error(`Tarjan low 未初始化：${node}`);
  return value;
};
const strongConnect = (node: string): void => {
  indices.set(node, index);
  lows.set(node, index);
  index += 1;
  stack.push(node);
  onStack.add(node);
  for (const next of edges.get(node) ?? []) {
    if (!indices.has(next)) {
      strongConnect(next);
      lows.set(node, Math.min(lowOf(node), lowOf(next)));
    } else if (onStack.has(next)) {
      lows.set(node, Math.min(lowOf(node), indexOf(next)));
    }
  }
  if (lows.get(node) === indices.get(node)) {
    const component: string[] = [];
    let current: string | undefined;
    do {
      current = stack.pop();
      if (current === undefined) throw new Error('Tarjan 栈下溢');
      onStack.delete(current);
      component.push(current);
    } while (current !== node);
    if (component.length > 1) cycles.push(component);
  }
};
for (const file of files) if (!indices.has(file)) strongConnect(file);

const violations: string[] = [];
for (const [from, targets] of edges) {
  for (const to of targets) {
    const violation = violationOf(from, to);
    if (violation !== undefined) {
      violations.push(
        `${relative(ROOT, from).replace(/\\/g, '/')} → ${relative(ROOT, to).replace(/\\/g, '/')}：${violation}`,
      );
    }
  }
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
  `- 跨层违规：**${String(violations.length)}**`,
  `- runtime-core 具体依赖：**${String(coreConcreteViolations.length)}**（含 \`import type\`；阶段4-d-7 / M3 硬门禁）`,
  `- 公开入口/根文件（\`src/*.ts\`，${String(entrypoints.length)} 个）：${entrypoints.map((entry) => `\`${entry}\``).join(' · ')}`,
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
if (violations.length > 0) {
  console.error(`arch:check 失败 —— ${String(violations.length)} 处跨层违规：`);
  for (const violation of violations) console.error(`  - ${violation}`);
}
if (coreConcreteViolations.length > 0) {
  console.error(`arch:check 失败 —— ${String(coreConcreteViolations.length)} 处 runtime-core 具体依赖：`);
  for (const violation of coreConcreteViolations) console.error(`  - ${violation}`);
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
  // 只在图干净时写快照：否则会把「本应拦截的违规」固化进文档快照。
  if (cycles.length > 0 || violations.length > 0 || coreConcreteViolations.length > 0) {
    console.error('arch:check 失败 —— 存在环/跨层违规/core 具体依赖，拒绝更新快照');
    process.exit(1);
  }
  writeFileSync(
    DOC,
    normalizeEol(docText.slice(0, startAt) + report + docText.slice(endAt + END.length)),
    'utf8',
  );
  console.log(`[arch:check] 已更新 docs/ARCHITECTURE.md 快照（${String(files.length)} 文件）`);
} else if (normalizeEol(currentBlock) !== normalizeEol(report)) {
  console.error('arch:check 失败 —— docs/ARCHITECTURE.md 的依赖快照已过期（运行 npm run arch:update）');
  if (cycles.length > 0 || violations.length > 0 || coreConcreteViolations.length > 0) process.exit(1);
  process.exit(1);
}

if (cycles.length > 0 || violations.length > 0 || coreConcreteViolations.length > 0) process.exit(1);
console.log(
  `[arch:check] OK —— ${String(files.length)} 文件 / 运行时环 0 / 跨层违规 0 / core 具体依赖 0 / 快照一致（入口 ${String(entrypoints.length)} 个）`,
);
