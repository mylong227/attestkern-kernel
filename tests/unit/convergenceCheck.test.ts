/**
 * `ConvergenceCheck` 的判据：预算比较 / 只降不升 / 未知指标 fail-closed。
 *
 * 门禁脚本不在 `tsconfig.test.json` 的 include 内，用 `GateScriptLoader` 运行时加载
 * （与其它门禁判据同一方式，in-process、不 spawn）。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 预算条目（与脚本内部形状一致的最小面）。 */
interface BudgetEntry {
  readonly max: number;
  readonly note: string;
}

/** 预算文件最小面。 */
interface Budget {
  readonly version: number;
  readonly updatedAt: string;
  readonly metrics: Readonly<Record<string, BudgetEntry>>;
}

/** 实测量最小面。 */
interface Row {
  readonly id: string;
  readonly actual: number;
}

/** 门禁模块最小面（不触发全仓实测）。 */
interface ConvergenceModule {
  readonly ConvergenceCheck: {
    docBytesOf(root: string): number;
    problemsOf(rows: readonly Row[], budget: Budget): string[];
    nextBudgetOf(
      rows: readonly Row[],
      current: Budget | undefined,
      force: boolean,
    ): { budget: Budget; problems: string[] };
  };
}

const budgetOf = (entries: Readonly<Record<string, number>>): Budget => {
  const metrics: Record<string, BudgetEntry> = {};
  for (const [id, max] of Object.entries(entries)) metrics[id] = { max, note: '' };
  return { version: 1, updatedAt: '2026-11-22', metrics };
};

const load = async (): Promise<ConvergenceModule['ConvergenceCheck']> => {
  const module = await GateScriptLoader.load<ConvergenceModule>(REPO, 'scripts/convergenceCheck.ts');
  return module.ConvergenceCheck;
};

test('活文档 UTF-8 字节数与检出的行尾格式无关', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-convergence-docs-'));
  const docs = join(directory, 'docs');
  const markdown = '# 标题\n正文\n';
  try {
    mkdirSync(docs);
    writeFileSync(join(directory, 'README.md'), markdown);
    writeFileSync(join(docs, 'manual.md'), markdown.replace(/\n/g, '\r\n'));
    const check = await load();
    assert.equal(check.docBytesOf(directory), 2 * Buffer.byteLength(markdown));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('problemsOf：实测 ≤ 预算为绿；超出 / 未知指标 / 缺预算均为红', async () => {
  const check = await load();
  assert.deepEqual(check.problemsOf([{ id: 'src.lines', actual: 10 }], budgetOf({ 'src.lines': 10 })), []);

  const over = check.problemsOf([{ id: 'src.lines', actual: 11 }], budgetOf({ 'src.lines': 10 }));
  assert.equal(over.length, 1);
  assert.ok(over[0]?.includes('src.lines'), over.join('\n'));

  const unknown = check.problemsOf([{ id: 'src.lines', actual: 1 }], budgetOf({ 'src.lines': 1, 'old.metric': 1 }));
  assert.equal(unknown.length, 1);
  assert.ok(unknown[0]?.includes('old.metric'), unknown.join('\n'));

  const missing = check.problemsOf([{ id: 'new.metric', actual: 1 }], budgetOf({}));
  assert.equal(missing.length, 1);
  assert.ok(missing[0]?.includes('new.metric'), missing.join('\n'));
});

test('nextBudgetOf：下降即采用新值，相等保持，上调被拒；--force 才允许上调', async () => {
  const check = await load();
  const current = budgetOf({ 'src.lines': 10, 'src.files': 5 });

  const lowered = check.nextBudgetOf(
    [
      { id: 'src.lines', actual: 8 },
      { id: 'src.files', actual: 5 },
    ],
    current,
    false,
  );
  assert.deepEqual(lowered.problems, []);
  assert.equal(lowered.budget.metrics['src.lines']?.max, 8);
  assert.equal(lowered.budget.metrics['src.files']?.max, 5);

  const raised = check.nextBudgetOf([{ id: 'src.lines', actual: 12 }], current, false);
  assert.equal(raised.problems.length, 1);
  assert.ok(raised.problems[0]?.includes('上调被拒绝'), raised.problems.join('\n'));
  assert.equal(raised.budget.metrics['src.lines']?.max, 10);

  const forced = check.nextBudgetOf([{ id: 'src.lines', actual: 12 }], current, true);
  assert.deepEqual(forced.problems, []);
  assert.equal(forced.budget.metrics['src.lines']?.max, 12);
});

test('nextBudgetOf：指标删除后预算同步清理（不留幽灵指标）', async () => {
  const check = await load();
  const current = budgetOf({ 'src.lines': 10, 'removed.metric': 3 });
  const next = check.nextBudgetOf([{ id: 'src.lines', actual: 9 }], current, false);
  assert.deepEqual(Object.keys(next.budget.metrics), ['src.lines']);
});

test('nextBudgetOf：预算缺失且未 force ⇒ 拒绝从零自举', async () => {
  const check = await load();
  const next = check.nextBudgetOf([{ id: 'src.lines', actual: 10 }], undefined, false);
  assert.equal(next.problems.length, 1);
  assert.match(next.problems[0] ?? '', /拒绝从零自举/u);
  assert.deepEqual(next.budget.metrics, {});
});

test('nextBudgetOf：force 上调时在 note 留痕', async () => {
  const check = await load();
  const current = budgetOf({ 'src.lines': 10 });
  const next = check.nextBudgetOf([{ id: 'src.lines', actual: 20 }], current, true);
  assert.equal(next.problems.length, 0);
  assert.equal(next.budget.metrics['src.lines']?.max, 20);
  assert.match(next.budget.metrics['src.lines']?.note ?? '', /--force 上调 10→20/u);
});