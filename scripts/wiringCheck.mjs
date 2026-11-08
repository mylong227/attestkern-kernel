/**
 * 接线审计门禁（M9 硬化收口）：把「声明」与「接线」的差距变成可执行的红灯。
 *
 * 这个仓库自认的最高频缺陷形态是**「文档说已通电，代码里没人 import」**（AUDIT §3.2）。
 * 旧的可达性脚本只从 `src/index.ts` 起算，于是 7 个公开子路径入口（tools / receipts /
 * sandbox / governance / mcp / workbench / workbench-view）被整棵算成死代码——数字看起来
 * 很糟，却无法区分「真孤儿」与「入口可达」。本门禁做五件事：
 *
 *  1. **入口完整**：`package.json` exports 的每个显式子路径都能映射到存在的 `src/*.ts`
 *     入口；可达性图的未解析 specifier 必须为 0；
 *  2. **可达预算**：以全部公开入口为根，不可达行数 ≤ 12,000（M9 收口实测 11,140；
 *     旧单根口径是 19,858——差额正是被脚本漏掉的 7 个入口带来的可达面）；
 *  3. **零入边逐条落账**：每个「从全部公开入口不可达且零入边」的文件都必须在
 *     `docs/WIRING.md` 的处置表里以完整路径出现（接线 / 入口 / 内部保留 / 删除四选一）；
 *  4. **文档不悬空**：`docs/WIRING.md` 里引用的每个 `src/...ts` 路径都必须真实存在
 *     （防「删除后文档还留着旧账」——与 maturity:check 同一纪律）；
 *  5. **数字不漂移**：文档里的四个头条数字（历史口径不可达行、显式入口口径不可达行、
 *     入口数、行数固定偏差）必须与本门禁刚算出的报告一致（2026-11-08 审计 P1：doc 曾
 *     同时留着 19,398 / 5,026 / 884 三套旧数）。
 *
 * 2026-11-08 审计 P0：旧实现 spawn `reachability.mjs` 并读 `.audit/reach.json`；禁止命名
 * 管道的沙箱里 spawn 直接 EPERM，门禁假红且原因不可见。现改为 **in-process**
 * `ReachabilityAudit.build(ROOT)`——不 spawn、不读文件、不依赖 `.audit/`。
 *
 * 用法：`npm run wiring:check`（已并入 `npm run verify` 与 `plan:check` 的 m9 判据）。
 * 需要先跑过一次 `npm run build` 吗？不需要：本门禁只读 `src/` 与 package.json。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ReachabilityAudit } from './reachability.mjs';

const ROOT = resolve(process.argv[2] ?? '.');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const pkg = JSON.parse(read('package.json'));

/** 不可达行预算（全部公开入口口径）。收口实测 11,140 行，留 +860 行余量。 */
const UNREACHABLE_LINE_BUDGET = 12_000;

/** 显式公开入口（跳过通配与 package.json；通配是兼容通道，不是承诺面）。 */
const explicitExports = Object.entries(pkg.exports ?? {}).filter(
  ([specifier]) => specifier !== './package.json' && !specifier.includes('*'),
);

const problems = [];
const notes = [];

// ---- 1. 重放可达性（单一事实源：ReachabilityAudit，in-process，无 spawn / 无快照文件） ----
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

// ---- 4. 零入边逐条落账 + 5. 数字不漂移 ----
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
      (zero) => zero.reachableFromEntries === false && !doc.includes(zero.path),
    );
    for (const zero of undocumented) {
      problems.push(
        `零入边未落账：${zero.path}（${String(zero.lines)} 行）——在 ${wiringDocPath} 的处置表里写明接线/入口/保留/删除`,
      );
    }
    // ---- 5. 数字不漂移（头条数字必须与本次报告一致） ----
    const format = (value) => value.toLocaleString('en-US');
    const headline = [
      { label: 'unreachableLines', needle: `${format(report.unreachableLines)} 行`, exactlyOnce: true },
      {
        label: 'unreachableFromEntriesLines',
        needle: `${format(report.unreachableFromEntriesLines)} 行`,
        exactlyOnce: false,
      },
      { label: 'entries', needle: `${String(report.entries.length)} 个`, exactlyOnce: false },
      { label: 'lineBias', needle: `${format(report.totalFiles)} 行固定偏差`, exactlyOnce: true },
    ];
    for (const { label, needle, exactlyOnce } of headline) {
      const count = doc.split(needle).length - 1;
      if (count === 0) {
        problems.push(`${wiringDocPath} 缺少头条数字「${needle}」（${label}）——请按本次报告更新文档`);
      } else if (exactlyOnce && count > 1) {
        problems.push(`${wiringDocPath} 的头条数字「${needle}」出现 ${String(count)} 次（应恰好 1 次）`);
      }
    }
  }

  // 文档引用的 src 路径必须真实存在（防旧账悬空）。
  const referenced = new Set(doc.match(/src\/[\w./-]+\.ts/g) ?? []);
  for (const relativePath of referenced) {
    if (!existsSync(join(ROOT, relativePath))) {
      problems.push(`${wiringDocPath} 引用了不存在的源码路径：${relativePath}`);
    }
  }
  notes.push(`零入边处置表引用 ${String(referenced.size)} 个源码路径，全部存在`);
}

if (problems.length > 0) {
  console.error(`wiring:check 失败 —— ${String(problems.length)} 处声明/接线缺口：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
for (const note of notes) console.log(`[wiring:check] ${note}`);
console.log(`[wiring:check] OK —— 公开入口完整、不可达行 ≤ ${String(UNREACHABLE_LINE_BUDGET)}、零入边全部落账`);
