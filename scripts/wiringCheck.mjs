/**
 * 接线审计门禁（M9 硬化收口）：把「声明」与「接线」的差距变成可执行的红灯。
 *
 * 这个仓库自认的最高频缺陷形态是**「文档说已通电，代码里没人 import」**（AUDIT §3.2）。
 * 旧的可达性脚本只从 `src/index.ts` 起算，于是 7 个公开子路径入口（tools / receipts /
 * sandbox / governance / mcp / workbench / workbench-view）被整棵算成死代码——数字看起来
 * 很糟，却无法区分「真孤儿」与「入口可达」。本门禁做四件事：
 *
 *  1. **入口完整**：`package.json` exports 的每个显式子路径都能映射到存在的 `src/*.ts`
 *     入口；`scripts/reachability.mjs` 的未解析 specifier 必须为 0；
 *  2. **可达预算**：以全部公开入口为根，不可达行数 ≤ 12,000（M9 收口实测 11,140；
 *     旧单根口径是 19,858——差额正是被脚本漏掉的 7 个入口带来的可达面）；
 *  3. **零入边逐条落账**：每个「从全部公开入口不可达且零入边」的文件都必须在
 *     `docs/WIRING.md` 的处置表里以完整路径出现（接线 / 入口 / 内部保留 / 删除四选一）；
 *  4. **文档不悬空**：`docs/WIRING.md` 里引用的每个 `src/...ts` 路径都必须真实存在
 *     （防「删除后文档还留着旧账」——与 maturity:check 同一纪律）。
 *
 * 用法：`npm run wiring:check`（已并入 `npm run verify` 与 `plan:check` 的 m9 判据）。
 * 需要先跑过一次 `npm run build` 吗？不需要：本门禁只读 `src/` 与 package.json。
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? '.');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const pkg = JSON.parse(read('package.json'));

/** 不可达行预算（全部公开入口口径）。收口实测 11,140 行，留 +860 行余量。 */
const UNREACHABLE_LINE_BUDGET = 12_000;

/** 显式公开入口（跳过通配与 package.json；通配是兼容通道，不是承诺面）。 */
const explicitExports = Object.entries(pkg.exports ?? {}).filter(
  ([specifier]) => specifier !== './package.json' && !specifier.includes('*'),
);

const problems = [];
const notes = [];

// ---- 1. 重放可达性（保持单一事实源：scripts/reachability.mjs） ----
const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'reachability.mjs'), ROOT], {
  cwd: ROOT,
  encoding: 'utf8',
});
if (run.status !== 0) {
  problems.push(`reachability.mjs 退出码 ${String(run.status)}：${(run.stderr || '').split('\n')[0]}`);
}
let report;
try {
  report = JSON.parse(read('.audit/reach.json'));
} catch (error) {
  problems.push(`读 .audit/reach.json 失败：${error instanceof Error ? error.message : String(error)}`);
}

if (report !== undefined) {
  if (report.unresolvedSpecifiers !== 0) {
    problems.push(`模块图有 ${String(report.unresolvedSpecifiers)} 个未解析 specifier（接线图不完整）`);
  }
  // ---- 2. 入口完整 ----
  if (report.missingExportTargets.length > 0) {
    for (const miss of report.missingExportTargets) {
      problems.push(`exports「${miss.specifier}」→ ${miss.target} 找不到源文件 ${miss.source}`);
    }
  }
  const expected = explicitExports.length;
  if (report.entries.length !== expected) {
    problems.push(
      `公开入口数不符：exports 显式键 ${String(expected)} 个，可达性图解析出 ${String(report.entries.length)} 个`,
    );
  }
  // ---- 3. 可达预算 ----
  if (report.unreachableFromEntriesLines > UNREACHABLE_LINE_BUDGET) {
    problems.push(
      `不可达行数 ${report.unreachableFromEntriesLines.toLocaleString('en-US')} 超过预算 ` +
        `${UNREACHABLE_LINE_BUDGET.toLocaleString('en-US')}（全部公开入口口径）`,
    );
  }
  notes.push(
    `入口 ${String(report.entries.length)} 个；可达 ${report.reachableFromEntriesLines.toLocaleString('en-US')} 行 / ` +
      `不可达 ${String(report.unreachableFromEntriesFiles)} 文件 ${report.unreachableFromEntriesLines.toLocaleString('en-US')} 行`,
  );
}

// ---- 4. 零入边逐条落账 ----
const wiringDocPath = 'docs/WIRING.md';
if (!existsSync(join(ROOT, wiringDocPath))) {
  problems.push(`缺少 ${wiringDocPath}（零入边处置与声明→接线对照的唯一落账处）`);
} else {
  const doc = read(wiringDocPath);
  for (const marker of ['## 3. 零入边处置', '## 4. 声明 → 接线', '## 5. 复现']) {
    if (!doc.includes(marker)) problems.push(`${wiringDocPath} 缺少小节「${marker}」`);
  }

  if (report !== undefined) {
    const undocumented = report.zeroInbound.filter(
      (z) => z.reachableFromEntries === false && !doc.includes(z.path),
    );
    for (const z of undocumented) {
      problems.push(
        `零入边未落账：${z.path}（${String(z.lines)} 行）——在 ${wiringDocPath} 的处置表里写明接线/入口/保留/删除`,
      );
    }
  }

  // 文档引用的 src 路径必须真实存在（防旧账悬空）。
  const referenced = new Set(doc.match(/src\/[\w./-]+\.ts/g) ?? []);
  for (const rel of referenced) {
    if (!existsSync(join(ROOT, rel))) {
      problems.push(`${wiringDocPath} 引用了不存在的源码路径：${rel}`);
    }
  }
  notes.push(`零入边处置表引用 ${String(referenced.size)} 个源码路径，全部存在`);
}

if (problems.length > 0) {
  console.error(`wiring:check 失败 —— ${String(problems.length)} 处声明/接线缺口：`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
for (const n of notes) console.log(`[wiring:check] ${n}`);
console.log(`[wiring:check] OK —— 公开入口完整、不可达行 ≤ ${String(UNREACHABLE_LINE_BUDGET)}、零入边全部落账`);
