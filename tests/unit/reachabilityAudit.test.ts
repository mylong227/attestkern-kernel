/**
 * `ReachabilityAudit.build(root)` 的判据（2026-11-08 审计 P0 回归）。
 *
 * 背景：`wiring:check` / `plan:check` 过去靠 spawn `reachability.ts` + 读 `.audit/reach.json`
 * 取数，禁止命名管道的沙箱里 spawn 直接 EPERM。现在两个门禁 in-process 调本类；本判据
 * 用一个最小 fixture 钉住报告字段与两套口径，防止「抽类时把语义抽丢」。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface EntryInfo {
  specifier: string;
  source: string;
  reachableFiles: number;
  reachableLines: number;
}

interface ReachabilityReport {
  totalFiles: number;
  unreachableLines: number;
  unreachableFromEntriesLines: number;
  unreachableFromEntriesFiles: number;
  unresolvedSpecifiers: number;
  entries: readonly EntryInfo[];
  missingExportTargets: readonly { specifier: string }[];
  zeroInbound: readonly { path: string; reachableFromEntries: boolean }[];
}

interface ReachabilityModule {
  ReachabilityAudit: {
    build(root: string): ReachabilityReport;
    summary(report: ReachabilityReport): { entries: number };
  };
}

const loadReachability = async (): Promise<ReachabilityModule['ReachabilityAudit']> => {
  const module = await GateScriptLoader.load<ReachabilityModule>(REPO, 'scripts/reachability.ts');
  return module.ReachabilityAudit;
};

/** 搭一个最小项目：入口 → kernel/a → kernel/b；orphan 谁都不 import。 */
const fixture = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-reachability-'));
  mkdirSync(join(root, 'src', 'kernel'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      exports: {
        '.': './dist/index.js',
        './tools': './dist/tools.js',
        './package.json': './package.json',
      },
    }),
  );
  writeFileSync(join(root, 'src', 'index.ts'), "export { a } from './kernel/a.ts';\n");
  writeFileSync(join(root, 'src', 'kernel', 'a.ts'), "import { b } from './b.ts';\nexport const a = b;\n");
  writeFileSync(join(root, 'src', 'kernel', 'b.ts'), 'export const b = 1;\n');
  writeFileSync(join(root, 'src', 'orphan.ts'), 'export const orphan = 1;\n');
  return root;
};

test('默认 JSON 资源须真实存在，且不计入源码闭包', async () => {
  const audit = await loadReachability();
  const root = fixture();
  try {
    mkdirSync(join(root, 'defaults'));
    writeFileSync(join(root, 'src', 'kernel', 'b.ts'),
      "import data from '../../defaults/messages.json' with { type: 'json' };\nexport const b = data;\n");
    assert.equal(audit.build(root).unresolvedSpecifiers, 1);
    writeFileSync(join(root, 'defaults', 'messages.json'), '{}');
    const report = audit.build(root);
    assert.equal(report.unresolvedSpecifiers, 0);
    assert.equal(report.entries[0]?.reachableFiles, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReachabilityAudit：两套口径 / 入口映射 / 缺失 exports 目标 / 零入边', async () => {
  const audit = await loadReachability();
  const root = fixture();
  try {
    const report = audit.build(root);
    assert.equal(report.totalFiles, 4, '四个 .ts 文件都应入图');
    assert.equal(report.unresolvedSpecifiers, 0, '相对导入应全部解析');
    // 显式入口 `.` 命中 src/index.ts；`./tools` 目标不存在 → 落 missingExportTargets。
    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0]?.source, 'src/index.ts');
    assert.equal(report.entries[0]?.reachableFiles, 3, '入口闭包 = index + kernel/a + kernel/b');
    assert.deepEqual(
      report.missingExportTargets.map((miss) => miss.specifier),
      ['./tools'],
    );
    // 两套口径：index-only 与 all-entries 在单入口 fixture 上等价。
    assert.equal(report.unreachableLines, report.unreachableFromEntriesLines);
    assert.equal(report.unreachableFromEntriesFiles, 1, '只有 orphan 从入口不可达');
    const orphan = report.zeroInbound.find((zero) => zero.path.endsWith('orphan.ts'));
    assert.ok(orphan !== undefined, 'orphan 应出现在零入边列表');
    assert.equal(orphan.reachableFromEntries, false);
    assert.equal(audit.summary(report).entries, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReachabilityAudit：缺 package.json / src 时 fail-closed（抛错而非空报告）', async () => {
  const audit = await loadReachability();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-reachability-empty-'));
  try {
    assert.throws(() => audit.build(root), /package\.json/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

