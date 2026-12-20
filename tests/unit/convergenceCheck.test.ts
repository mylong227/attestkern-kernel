/**
 * `ConvergenceCheck` 的判据：预算比较 / 只降不升 / 未知指标 fail-closed。
 *
 * 门禁脚本不在 `tsconfig.test.json` 的 include 内，用 `GateScriptLoader` 运行时加载
 * （与其它门禁判据同一方式，in-process、不 spawn）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
  readonly observeOnly?: boolean;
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
      reason?: string,
    ): { budget: Budget; problems: string[] };
    run(argv: readonly string[]): number;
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

  const forced = check.nextBudgetOf([{ id: 'src.lines', actual: 12 }], current, true, '口径升级');
  assert.deepEqual(forced.problems, []);
  assert.equal(forced.budget.metrics['src.lines']?.max, 12);
});

test('nextBudgetOf：--force 缺 reason ⇒ fail-closed，不产生预算', async () => {
  const check = await load();
  const current = budgetOf({ 'src.lines': 10 });
  const missing = check.nextBudgetOf([{ id: 'src.lines', actual: 12 }], current, true);
  assert.equal(missing.problems.length, 1);
  assert.match(missing.problems[0] ?? '', /--reason/u);
  assert.deepEqual(missing.budget.metrics, {});
});

test('nextBudgetOf：--update 不追加历史叙事（note 原样保留）', async () => {
  const check = await load();
  const current: Budget = {
    version: 1,
    updatedAt: '2026-11-22',
    metrics: { 'src.lines': { max: 10, note: '口径说明' } },
  };
  const next = check.nextBudgetOf([{ id: 'src.lines', actual: 9 }], current, false);
  assert.equal(next.problems.length, 0);
  assert.equal(next.budget.metrics['src.lines']?.note, '口径说明');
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

test('nextBudgetOf：force 上调时 note 替换为一句理由，不追加历史', async () => {
  const check = await load();
  const current: Budget = {
    version: 1,
    updatedAt: '2026-11-22',
    metrics: {
      'src.lines': { max: 10, note: '旧口径说明' },
      'src.files': { max: 100, note: '保留的说明' },
    },
  };
  const next = check.nextBudgetOf(
    [
      { id: 'src.lines', actual: 20 },
      { id: 'src.files', actual: 5 },
    ],
    current,
    true,
    '  AST   口径升级  ',
  );
  assert.equal(next.problems.length, 0);
  assert.equal(next.budget.metrics['src.lines']?.max, 20);
  assert.equal(next.budget.metrics['src.lines']?.note, '理由：AST 口径升级');
  assert.equal(next.budget.metrics['src.files']?.note, '保留的说明');
  assert.equal(JSON.stringify(next.budget).includes('--force 上调'), false);
});

test('run：--update --force 缺 --reason ⇒ exit 1 且不写盘', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-convergence-reason-'));
  try {
    const check = await load();
    assert.equal(check.run(['--update', '--force', directory]), 1);
    assert.equal(existsSync(join(directory, 'defaults/convergence-budget.json')), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('run：带 --reason 时写盘且 note 是理由（--reason 的值不被当成根目录）', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'attestkern-convergence-update-'));
  const write = (relativePath: string, content: string): void => {
    const file = join(directory, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  try {
    write('package.json', JSON.stringify({ name: 'fixture', exports: {}, scripts: {} }));
    write('src/index.ts', 'export const x = 1;\n');
    write('src/contracts/ports/config/attestConfig.ts', 'export interface AttestConfig {\n  readonly a?: string;\n}\n');
    write('src/contracts/ports/config/resolvedConfig.ts', 'export interface ResolvedConfig {\n  readonly a: string;\n}\n');
    write('src/kernel/core/turnRunner/turnRunnerOptions.ts', 'export interface TurnRunnerOptions {\n  readonly a?: string;\n}\n');
    write('src/kernel/core/turnRunner/turnServices.ts', '');
    write('src/kernel/core/turnRunner/turnCompletionServices.ts', '');
    write('src/kernel/core/turn/turnPolicy.ts', 'export class TurnPolicy {\n  public readonly a = 1;\n}\n');
    write('src/kernel/config/kernelEnv.ts', 'export const SOURCE = process.env;\n');
    // 阶段3.4-c3-b：ENV 登记表归契约层，门禁扫描点随实现迁移；fixture 补该路径保持结构一致。
    write('src/contracts/ports/config/envName.ts', 'export const ENV = {} as const;\n');
    for (const directoryName of ['docs', 'scripts', 'tests']) {
      mkdirSync(join(directory, directoryName), { recursive: true });
    }
    write(
      'defaults/convergence-budget.json',
      JSON.stringify(
        {
          version: 1,
          updatedAt: '2026-12-11',
          metrics: {
            'config.fields': { max: 1, note: '旧口径说明' },
            'pkg.subpaths': { max: 999, note: '保留的说明' },
          },
        },
        null,
        2,
      ),
    );
    const check = await load();
    assert.equal(check.run(['--update', '--force', '--reason', 'AST 口径升级', directory]), 0);
    const written = JSON.parse(
      readFileSync(join(directory, 'defaults/convergence-budget.json'), 'utf8'),
    ) as Budget;
    assert.equal(written.metrics['config.fields']?.note, '理由：AST 口径升级');
    assert.equal(written.metrics['pkg.subpaths']?.note, '保留的说明');
    assert.equal(JSON.stringify(written).includes('--force 上调'), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('观察指标：体量项既不阻断也不写回预算（阶段5体量 KPI 退役）', async () => {
  const check = await load();
  const observed = [{ id: 'src.lines', actual: 999999, observeOnly: true }];
  assert.deepEqual(check.problemsOf(observed, budgetOf({})), []);
  const next = check.nextBudgetOf(observed, budgetOf({ 'src.lines': 10 }), false);
  assert.deepEqual(next.problems, []);
  assert.deepEqual(Object.keys(next.budget.metrics), []);
});