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
 *      kernel    → contracts/kernel；protocols 仅 `kernel/adapters/mcp` 与 `kernel/composition`；
 *      protocols → contracts/protocols；kernel 仅 `kernel/protocolsSupport.ts`；
 *      entry     → 不限制（组合根/入口可依赖任意层）。
 *  - `docs/ARCHITECTURE.md` 的 `arch:report` 块由本脚本生成；`--update` 写入，缺省校验。
 *
 * 用法：`npm run arch:check` / `npm run arch:update`。
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '.');
const UPDATE = process.argv.includes('--update');
const SRC = join(ROOT, 'src');
const DOC = join(ROOT, 'docs', 'ARCHITECTURE.md');
const START = '<!-- arch:report:start -->';
const END = '<!-- arch:report:end -->';

/**
 * 统一行尾再比较/写盘。
 *
 * 2026-11-08 CI 实锤：Windows 检出（core.autocrlf=true）会把整份文档换成 CRLF，而
 * `--update` 写入的 report 是 LF ⇒ 同一份快照在 Windows CI 上判「过期」、本地却绿。
 * 行尾不是快照语义的一部分，比较与写入都必须先归一。
 */
const normalizeEol = (text) => text.replace(/\r\n/g, '\n');

const files = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.isFile() && path.endsWith('.ts') && !path.endsWith('.d.ts')) files.push(path);
  }
})(SRC);

const byPath = new Set(files);
const lineCount = new Map(files.map((file) => [file, readFileSync(file, 'utf8').split('\n').length]));

/** 去掉注释与 `import type` / `export type`（类型依赖不进入运行时图）。 */
const runtimeSource = (text) => {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*(?:import|export)\s+type\b[^;]*;?/gm, '');
}

const specRe = /(?:^|\n)\s*(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
const dynRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

const edges = new Map();
for (const file of files) {
  const text = runtimeSource(readFileSync(file, 'utf8'));
  const targets = new Set();
  for (const re of [specRe, dynRe]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text))) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const resolved = resolve(dirname(file), spec);
      const candidates = [];
      if (resolved.endsWith('.js')) candidates.push(resolved.slice(0, -3) + '.ts');
      candidates.push(resolved + '.ts', resolved, join(resolved, 'index.ts'));
      const hit = candidates.find((candidate) => byPath.has(candidate));
      if (hit) targets.add(hit);
    }
  }
  edges.set(file, targets);
}

/** 层归属。 */
const layerOf = (file) => {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  if (rel.startsWith('src/contracts/')) return 'contracts';
  if (rel.startsWith('src/protocols/')) return 'protocols';
  if (rel.startsWith('src/kernel/')) return 'kernel';
  return 'entry';
}

/** 跨层边是否合法（返回违规原因或 undefined）。 */
const violationOf = (from, to) => {
  const fromLayer = layerOf(from);
  const toLayer = layerOf(to);
  if (fromLayer === 'entry' || fromLayer === toLayer) return undefined;
  const rel = relative(ROOT, from).replace(/\\/g, '/');
  const target = relative(ROOT, to).replace(/\\/g, '/');
  if (fromLayer === 'contracts') return 'contracts 只能依赖 contracts（契约必须是依赖图的叶子）';
  if (fromLayer === 'kernel' && toLayer === 'protocols') {
    const exception =
      rel.startsWith('src/kernel/adapters/mcp/') || rel.startsWith('src/kernel/composition/');
    return exception ? undefined : 'kernel → protocols 仅允许 adapters/mcp 与 composition';
  }
  if (fromLayer === 'protocols' && toLayer === 'kernel') {
    return target.endsWith('/kernel/protocolsSupport.ts')
      ? undefined
      : 'protocols → kernel 只允许 protocolsSupport.ts（单一支撑面）';
  }
  if (fromLayer === 'protocols') return undefined; // contracts 是允许的依赖方向
  return undefined;
}

// Tarjan SCC（运行时图）
let index = 0;
const stack = [];
const onStack = new Set();
const indices = new Map();
const lows = new Map();
const cycles = [];
const strongConnect = (node) => {
  indices.set(node, index);
  lows.set(node, index);
  index += 1;
  stack.push(node);
  onStack.add(node);
  for (const next of edges.get(node) ?? []) {
    if (!indices.has(next)) {
      strongConnect(next);
      lows.set(node, Math.min(lows.get(node), lows.get(next)));
    } else if (onStack.has(next)) {
      lows.set(node, Math.min(lows.get(node), indices.get(next)));
    }
  }
  if (lows.get(node) === indices.get(node)) {
    const component = [];
    let current;
    do {
      current = stack.pop();
      onStack.delete(current);
      component.push(current);
    } while (current !== node);
    if (component.length > 1) cycles.push(component);
  }
}
for (const file of files) if (!indices.has(file)) strongConnect(file);

const violations = [];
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

const layerStats = new Map(
  ['entry', 'contracts', 'kernel', 'protocols'].map((layer) => [
    layer,
    { files: 0, lines: 0, internal: 0, outbound: 0 },
  ]),
);
const topFanIn = new Map(files.map((file) => [file, 0]));
for (const file of files) {
  const stat = layerStats.get(layerOf(file));
  stat.files += 1;
  stat.lines += lineCount.get(file) ?? 0;
}
for (const [from, targets] of edges) {
  const fromLayer = layerOf(from);
  for (const to of targets) {
    topFanIn.set(to, (topFanIn.get(to) ?? 0) + 1);
    if (fromLayer === layerOf(to)) layerStats.get(fromLayer).internal += 1;
    else layerStats.get(fromLayer).outbound += 1;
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
  ...['entry', 'contracts', 'kernel', 'protocols'].map((layer) => {
    const stat = layerStats.get(layer);
    return `| ${layer} | ${String(stat.files)} | ${stat.lines.toLocaleString('en-US')} | ${String(stat.internal)} | ${String(stat.outbound)} |`;
  }),
  '',
  `- 运行时依赖环：**${String(cycles.length)}**（Tarjan SCC，` + '`import type` 不计）',
  `- 跨层违规：**${String(violations.length)}**`,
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
  writeFileSync(
    DOC,
    normalizeEol(docText.slice(0, startAt) + report + docText.slice(endAt + END.length)),
    'utf8',
  );
  console.log(`[arch:check] 已更新 docs/ARCHITECTURE.md 快照（${String(files.length)} 文件）`);
} else if (normalizeEol(currentBlock) !== normalizeEol(report)) {
  console.error('arch:check 失败 —— docs/ARCHITECTURE.md 的依赖快照已过期（运行 npm run arch:update）');
  if (cycles.length > 0 || violations.length > 0) process.exit(1);
  process.exit(1);
}

if (cycles.length > 0 || violations.length > 0) process.exit(1);
console.log(
  `[arch:check] OK —— ${String(files.length)} 文件 / 运行时环 0 / 跨层违规 0 / 快照一致（入口 ${String(entrypoints.length)} 个）`,
);
