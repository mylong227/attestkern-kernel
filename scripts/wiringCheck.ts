/**
 * 接线审计门禁：把「声明了却没人 import」与「exports 指向不存在的源文件」变成红灯。
 *
 * ## 本门禁只做结构事实（2026-11-22 收敛）
 *
 * 旧实现还负责四件事，现已移出：
 *  - **不可达行数预算** → `drift:check`（`reach.indexUnreachableLines`，单一指标来源）；
 *  - **WIRING 头条数字/小节标题核对** → 删除。文档写死会随代码变化的数字，等于给
 *    每次重构加一道「先改文档」的税；数字只由 `drift:check` 输出，文档不再复述。
 *
 * 保留的三件事都是**结构可证伪**的：
 *
 *  1. **入口完整**：`package.json` exports 的每个显式子路径都能映射到存在的 `src/*.ts`，
 *     模块图无未解析 specifier；
 *  2. **零入边逐条落账**：每个「从全部公开入口不可达且零入边」的文件，都必须在
 *     `docs/WIRING.md` 的处置表里以完整路径出现（接线 / 入口 / 内部保留 / 删除四选一）；
 *  3. **文档不悬空**：`docs/WIRING.md` 引用的每个 `src/...ts` 路径必须真实存在。
 *
 * 用法：`npm run wiring:check`（已并入 `npm run verify`）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ReachabilityAudit } from './reachability.ts';

const ROOT = resolve(process.argv[2] ?? '.');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  readonly exports?: Readonly<Record<string, unknown>>;
};

/** 显式公开入口（跳过通配与 package.json；通配是兼容通道，不是承诺面）。 */
const explicitExports = Object.entries(pkg.exports ?? {}).filter(
  ([specifier]) => specifier !== './package.json' && !specifier.includes('*'),
);

const problems: string[] = [];
const notes: string[] = [];

let report;
try {
  report = ReachabilityAudit.build(ROOT);
} catch (error) {
  problems.push(`可达性构图失败：${error instanceof Error ? error.message : String(error)}`);
}

if (report !== undefined) {
  if (report.unresolvedSpecifiers !== 0) {
    problems.push(`模块图有 ${String(report.unresolvedSpecifiers)} 个未解析 specifier（接线图不完整）`);
  }
  for (const miss of report.missingExportTargets) {
    problems.push(`exports「${miss.specifier}」→ ${miss.target} 找不到源文件 ${miss.source}`);
  }
  if (report.entries.length !== explicitExports.length) {
    problems.push(
      `公开入口数不符：exports 显式键 ${String(explicitExports.length)} 个，可达性图解析出 ${String(report.entries.length)} 个`,
    );
  }
  notes.push(
    `入口 ${String(report.entries.length)} 个；零入边 ${String(report.zeroInbound.length)} 个` +
      `（不可达行预算见 drift:check）`,
  );
}

const wiringDocPath = 'docs/WIRING.md';
if (!existsSync(join(ROOT, wiringDocPath))) {
  problems.push(`缺少 ${wiringDocPath}（零入边处置的唯一落账处）`);
} else {
  const doc = read(wiringDocPath);
  if (report !== undefined) {
    for (const zero of report.zeroInbound) {
      if (zero.reachableFromEntries === false && !doc.includes(zero.path)) {
        problems.push(
          `零入边未落账：${zero.path}（${String(zero.lines)} 行）——在 ${wiringDocPath} 的处置表里写明接线/入口/保留/删除`,
        );
      }
    }
  }
  const referenced = new Set(doc.match(/src\/[\w./-]+\.ts/g) ?? []);
  for (const relativePath of referenced) {
    if (!existsSync(join(ROOT, relativePath))) {
      problems.push(`${wiringDocPath} 引用了不存在的源码路径：${relativePath}`);
    }
  }
  notes.push(`零入边处置表引用 ${String(referenced.size)} 个源码路径，全部存在`);
}

// 文档命令不悬空：README 里写的每个 `npm run X` 必须在 package.json scripts 里真实存在
// （2026-12-10 审计：README 引用已删除的 cross:check，新用户第一步即撞 missing script）。
const readmePath = 'README.md';
if (!existsSync(join(ROOT, readmePath))) {
  problems.push(`缺少 ${readmePath}`);
} else {
  const pkgScripts = new Set(
    Object.keys(
      (pkg as { scripts?: Readonly<Record<string, string>> }).scripts ?? {},
    ),
  );
  const readme = read(readmePath);
  const commands = new Set(readme.match(/npm run ([\w:-]+)/g) ?? []);
  for (const raw of commands) {
    const script = raw.slice('npm run '.length);
    if (!pkgScripts.has(script)) {
      problems.push(`${readmePath} 引用了不存在的 npm script：${script}（package.json scripts 无此项）`);
    }
  }
  notes.push(`README 引用 ${String(commands.size)} 个 npm script，全部存在`);
}

if (problems.length > 0) {
  console.error(`wiring:check 失败 —— ${String(problems.length)} 处声明/接线缺口：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
for (const note of notes) console.log(`[wiring:check] ${note}`);
console.log('[wiring:check] OK —— 公开入口完整、零入边全部落账、文档路径与 npm script 不悬空');
