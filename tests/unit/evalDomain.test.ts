// eval 域迁回判据（M22）——口径库四模块的行为锁定。
// 覆盖：AbMetrics（pass@k / pass^k / tokensPerSolved / 配对 bootstrap 可复算）、
// LongMemEval（recall@k / MRR / trust 过滤）、TracePatchPlanner（失败信号 → 四步计划）、
// LongTaskCatalog（fail-closed 校验/加载/过滤）、LongTaskRunPlan（参数解析 / skip 判定）、
// LongTaskFailureBreakdownCounter、LongTaskSessionUsage、LongTaskSandbox（隔离物化）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AbMetrics, type AbRun } from '../../src/kernel/eval/abMetrics.ts';
import { LongMemEval } from '../../src/kernel/eval/longMemEval.ts';
import { TracePatchPlanner } from '../../src/kernel/eval/tracePatchPlanner.ts';
import { LongTaskCatalog } from '../../src/kernel/eval/longTaskCatalog/longTaskCatalog.ts';
import { LongTaskFailureBreakdownCounter } from '../../src/kernel/eval/longTaskCatalog/longTaskFailureBreakdownCounter.ts';
import { LongTaskRunPlan } from '../../src/kernel/eval/longTaskCatalog/longTaskRunPlan.ts';
import { LongTaskSandbox } from '../../src/kernel/eval/longTaskCatalog/longTaskSandbox.ts';
import { LongTaskSelfCheck } from '../../src/kernel/eval/longTaskCatalog/longTaskSelfCheck.ts';
import { LongTaskSessionUsage } from '../../src/kernel/eval/longTaskCatalog/longTaskSessionUsage.ts';

const run = (ok: boolean, tokens = 100, wallMs = 1_000): AbRun => ({ ok, tokens, wallMs });

test('AbMetrics.summarize：pass@1 / pass@k / pass^k / tokensPerSolved', () => {
  const summary = AbMetrics.summarize([run(true, 200), run(false, 100), run(true, 300)]);
  assert.equal(summary.runs, 3);
  assert.equal(summary.successes, 2);
  assert.ok(Math.abs(summary.passAt1 - 2 / 3) < 1e-12);
  assert.equal(summary.passAtK, true);
  assert.equal(summary.passAllK, false);
  assert.equal(summary.tokens, 600);
  assert.ok(Math.abs((summary.tokensPerSolved ?? 0) - 300) < 1e-12);
});

test('AbMetrics.summarize：无成功时 tokensPerSolved 为 null，不臆造 0', () => {
  const summary = AbMetrics.summarize([run(false), run(false)]);
  assert.equal(summary.passAtK, false);
  assert.equal(summary.tokensPerSolved, null);
  assert.equal(AbMetrics.summarize([]).passAt1, 0);
});

test('AbMetrics.paired：bootstrap 固定种子可复算，n<3 退化为点估计', () => {
  const a = [run(true), run(false), run(true), run(false)];
  const b = [run(true), run(true), run(true), run(false)];
  const first = AbMetrics.paired(a, b);
  const second = AbMetrics.paired(a, b);
  assert.deepEqual(first, second); // 同输入同字节（确定性）
  assert.equal(first.n, 4);
  assert.ok(Math.abs(first.successDelta - 0.25) < 1e-12);
  assert.equal(first.tokenRatio, 1);
  const tiny = AbMetrics.paired([run(true)], [run(false)]);
  assert.deepEqual(tiny.successDeltaCi95, [tiny.successDelta, tiny.successDelta]);
});

test('LongMemEval.score：recall@k / MRR / trust 过滤', async () => {
  const cases = [
    {
      id: 'c1',
      question: '端口是什么?',
      answer: '8787',
      facts: [{ text: '服务端口是 8787' }, { text: '无关事实' }],
    },
  ];
  const report = await LongMemEval.score(cases, async () => [
    { text: '无关事实' },
    { text: '服务端口是 8787' },
  ], 2);
  assert.equal(report.hits, 1);
  assert.equal(report.results[0]?.rank, 2);
  assert.ok(Math.abs(report.mrr - 0.5) < 1e-12);
  const trusted = await LongMemEval.score(
    [{ id: 'c2', question: 'q', answer: 'secret', facts: [{ text: 'x', trust: 'untrusted' }] }],
    async () => [{ text: 'secret', trust: 'untrusted' }],
    1,
    true,
  );
  assert.equal(trusted.hits, 0); // trustedOnly 过滤掉 untrusted 召回
});

test('TracePatchPlanner：失败信号 → 确定性四步计划', () => {
  const plan = TracePatchPlanner.plan([
    { tool: 'bash', ok: false, output: 'TS2345: src/kernel/eval/abMetrics.ts:1 error', command: 'npm test' },
    { tool: 'bash', ok: true, output: 'all green' },
  ]);
  assert.equal(plan.schemaVersion, 1);
  assert.equal(plan.failures.length, 1);
  assert.deepEqual(plan.files, ['src/kernel/eval/abMetrics.ts']);
  assert.deepEqual(plan.commands, ['npm test']);
  assert.deepEqual(plan.steps.map((step) => step.id), ['reproduce', 'inspect', 'fix', 'verify']);
  assert.ok(TracePatchPlanner.toMarkdown(plan).includes('# trace → patch 计划'));
  // 同输入同输出（确定性）
  assert.deepEqual(TracePatchPlanner.plan([
    { tool: 'bash', ok: false, output: 'TS2345: src/kernel/eval/abMetrics.ts:1 error', command: 'npm test' },
    { tool: 'bash', ok: true, output: 'all green' },
  ]), plan);
});

test('LongTaskCatalog.validate：合法 spec 通过；坏 id / 越界路径 / 缺验收 / 超界超时全拒', () => {
  const good = LongTaskCatalog.validate({
    id: 'task-1',
    prompt: '把端口改成 8787',
    repo: 'repo-1',
    verifyCommand: 'node verify.mjs',
    expectedFiles: ['src/index.js'],
    timeoutMs: 180_000,
    maxTokens: 50_000,
  });
  assert.ok(good.ok && good.spec !== undefined);
  // R5：tier 缺省归 L1（旧任务 JSON 无此字段）；显式给了就必须是三档之一。
  assert.equal(good.spec.tier, 'L1');
  const tiered = LongTaskCatalog.validate({
    id: 'task-3',
    prompt: '跨目录重构',
    repo: 'repo-3',
    verifyCommand: 'node verify.mjs',
    expectedFiles: [],
    timeoutMs: 180_000,
    maxTokens: 50_000,
    tier: 'L3',
  });
  assert.ok(tiered.ok && tiered.spec !== undefined);
  assert.equal(tiered.spec.tier, 'L3');
  const badTier = LongTaskCatalog.validate({
    id: 'task-4',
    prompt: '伪造档位',
    repo: 'repo-4',
    verifyCommand: 'node verify.mjs',
    expectedFiles: [],
    timeoutMs: 180_000,
    maxTokens: 50_000,
    tier: 'L9',
  });
  assert.equal(badTier.ok, false);
  assert.ok(badTier.errors.some((message) => message.includes('tier')));
  // 纯代码修复任务：没有可推导的产物文件（交付物由 verifyCommand 判定）。
  const noDeliverable = LongTaskCatalog.validate({
    id: 'task-2',
    prompt: '修掉 off-by-one',
    repo: 'repo-2',
    verifyCommand: 'node verify.mjs',
    expectedFiles: [],
    timeoutMs: 180_000,
    maxTokens: 50_000,
  });
  assert.ok(noDeliverable.ok && noDeliverable.spec !== undefined);
  assert.equal(noDeliverable.spec.expectedFiles.length, 0);
  const bad = LongTaskCatalog.validate({
    id: 'BAD_ID',
    prompt: '',
    repo: '../escape',
    verifyCommand: '',
    expectedFiles: ['/abs/path', 'a/../../b'],
    timeoutMs: 1,
    maxTokens: 1,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((message) => message.includes('id')));
  assert.ok(bad.errors.some((message) => message.includes('越界')));
  assert.ok(bad.errors.some((message) => message.includes('verifyCommand')));
});

test('LongTaskCatalog.load / filter：fail-closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longtask-'));
  try {
    assert.throws(() => LongTaskCatalog.load(join(dir, 'missing')), /任务目录不存在/);
    const tasks = join(dir, 'tasks');
    mkdirSync(tasks);
    writeFileSync(join(tasks, 'a.json'), '{broken');
    assert.throws(() => LongTaskCatalog.load(dir), /JSON 解析失败/);
    writeFileSync(join(tasks, 'a.json'), JSON.stringify({
      id: 'task-1', prompt: 'p', repo: 'r1', verifyCommand: 'v',
      expectedFiles: ['x'], timeoutMs: 60_000, maxTokens: 9_000,
    }));
    const specs = LongTaskCatalog.load(dir);
    assert.equal(specs.length, 1);
    assert.throws(() => LongTaskCatalog.filter(specs, ['unknown']), /未知任务 id/);
    assert.equal(LongTaskCatalog.filter(specs, ['task-1']).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LongTaskRunPlan：参数解析 fail-closed + skip 判定 + dry-run 报告', () => {
  const options = LongTaskRunPlan.parseArgs(
    ['--k', '3', '--only=a,b', '--timeout-scale=2', '--tasks', 'x'],
    { tasksDir: 'default' },
  );
  assert.equal(options.k, 3);
  assert.deepEqual(options.only, ['a', 'b']);
  assert.equal(options.timeoutScale, 2);
  assert.throws(() => LongTaskRunPlan.parseArgs(['--unknown'], { tasksDir: 'd' }), /未知参数/);
  assert.throws(() => LongTaskRunPlan.parseArgs(['--k', '0'], { tasksDir: 'd' }), /--k/);
  const saved = process.env['ATTESTKERN_API_KEY'];
  delete process.env['ATTESTKERN_API_KEY'];
  try {
    assert.ok(LongTaskRunPlan.skipReason({})?.includes('skipped'));
    assert.equal(LongTaskRunPlan.skipReason({ ATTESTKERN_API_KEY: 'k' }), undefined);
  } finally {
    if (saved !== undefined) process.env['ATTESTKERN_API_KEY'] = saved;
  }
  const report = LongTaskRunPlan.dryRunReport(options, []);
  assert.equal(report['dryRun'], true);
  assert.equal(report['k'], 3);
});

test('LongTaskFailureBreakdownCounter / LongTaskSessionUsage：失败模式与 token 口径', () => {
  const breakdown = LongTaskFailureBreakdownCounter.summarize([{
    runs: [
      { ...run(true), exitCode: 0, timedOut: false, verifyOk: true, missingFiles: [], transcript: '' },
      { ...run(false), exitCode: 1, timedOut: true, verifyOk: false, missingFiles: ['x'], transcript: '' },
    ],
  }]);
  assert.equal(breakdown.failed, 1);
  assert.equal(breakdown.timedOut, 1);
  assert.equal(breakdown.verifyFailed, 1);
  assert.equal(breakdown.missingFiles, 1);
  const jsonl = [
    JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 120 } } }),
    'broken line',
    JSON.stringify({ type: 'tool', payload: {} }),
    JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 30 } } }),
  ].join('\n');
  assert.equal(LongTaskSessionUsage.tokensOfJsonl(jsonl), 150);
});

test('LongTaskSandbox.materialize：fixture 复制 + 缺失 fail-closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'sandbox-'));
  try {
    const spec = {
      id: 'task-1', prompt: 'p', repo: 'repo-1', verifyCommand: 'v',
      expectedFiles: ['x'], timeoutMs: 60_000, maxTokens: 9_000, tier: 'L1',
    } as const;
    assert.throws(
      () => LongTaskSandbox.materialize({ spec, fixturesRoot: join(root, 'none'), rootDir: root, initGit: false }),
      /fixture 不存在/,
    );
    const fixtures = join(root, 'fixtures', 'repo-1');
    mkdirSync(fixtures, { recursive: true });
    writeFileSync(join(fixtures, 'marker.txt'), 'hi');
    const sandbox = LongTaskSandbox.materialize({
      spec,
      fixturesRoot: join(root, 'fixtures'),
      rootDir: join(root, 'work'),
      initGit: false,
    });
    assert.equal(sandbox.git, false);
    assert.ok(sandbox.dir.includes('task-1-'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LongTaskSelfCheck：目录形参考解（R5 多文件任务）整体覆盖沙箱并通过验证器', async () => {
  const root = mkdtempSync(join(tmpdir(), 'selfcheck-dir-'));
  try {
    const tasksDir = join(root, 'tasks');
    const fixture = join(tasksDir, 'fixtures', 'r');
    const solutions = join(tasksDir, 'solutions');
    const verifiers = join(tasksDir, 'verifiers');
    // fixture：src/index.js 是桩；参考解目录额外创建 lib/util.js（多文件交付）。
    mkdirSync(join(fixture, 'src'), { recursive: true });
    writeFileSync(join(fixture, 'src', 'index.js'), 'module.exports = { notDone: true };\n', 'utf8');
    writeFileSync(join(fixture, 'README.md'), 'spec\n', 'utf8');
    const solutionDir = join(solutions, 't-dir');
    mkdirSync(join(solutionDir, 'src', 'lib'), { recursive: true });
    mkdirSync(verifiers, { recursive: true });
    writeFileSync(join(solutionDir, 'src', 'index.js'), 'const { double } = require("./lib/util.js");\nmodule.exports = { double };\n', 'utf8');
    writeFileSync(join(solutionDir, 'src', 'lib', 'util.js'), 'const double = (n) => n * 2;\nmodule.exports = { double };\n', 'utf8');
    writeFileSync(join(solutions, 't-dir.README.md'), 'solution readme\n', 'utf8');
    writeFileSync(
      join(verifiers, 't-dir.mjs'),
      "import { createRequire } from 'node:module';\nconst require2 = createRequire(process.cwd() + '/');\nconst { double } = require2('./src/index.js');\nif (double(21) !== 42) throw new Error('double broken');\nconsole.log('ok');\n",
      'utf8',
    );
    const spec = {
      id: 't-dir', prompt: '实现 double', repo: 'r', verifyCommand: 'node verify.mjs',
      expectedFiles: ['src/lib/util.js'], timeoutMs: 30_000, maxTokens: 1_000, tier: 'L2',
    } as const;
    const report = await LongTaskSelfCheck.run({ specs: [spec], tasksDir, rootDir: join(root, 'runs') });
    assert.equal(report.ok, true, `目录解自检应通过：${JSON.stringify(report.items)}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
