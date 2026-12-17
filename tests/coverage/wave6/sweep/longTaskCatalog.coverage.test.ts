/**
 * wave6 清扫 · 长任务目录 / CLI 计划 / transcript / token 读取。
 *
 * 覆盖：
 *  - `LongTaskCatalog`：validate 的全部字段守卫与 expectedFiles 越界/去重、load 的
 *    缺目录/非目录/空目录/坏 JSON/重复 id、filter 的未知 id；
 *  - `LongTaskRunPlan`：`--flag value` / `--flag=value`、未知旗标、缺值、范围校验、
 *    skipReason 与 dryRunReport；
 *  - `LongTaskSessionUsage`：坏行/非 model 行/非数值 usage 跳过，缺失文件与目录读回 0；
 *  - `LongTaskTranscripts`：目录创建与 1 基运行序号文件名。
 *
 * 仅使用 `attestkern-cov-w-` 临时目录，不调模型、不触网。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, test } from 'vitest';

import { LongTaskCatalog } from '../../../../src/kernel/eval/longTaskCatalog/longTaskCatalog.ts';
import { LongTaskRunPlan } from '../../../../src/kernel/eval/longTaskCatalog/longTaskRunPlan.ts';
import { LongTaskSessionUsage } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSessionUsage.ts';
import { LongTaskTranscripts } from '../../../../src/kernel/eval/longTaskCatalog/longTaskTranscripts.ts';
import type { LongTaskSpec } from '../../../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 一份合法任务 JSON。 */
const taskOf = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'task-one',
  prompt: '实现功能',
  repo: 'fixture-one',
  verifyCommand: 'node verify.mjs',
  expectedFiles: ['out/result.json'],
  timeoutMs: 180_000,
  maxTokens: 100_000,
  ...extra,
});

const specOf = (extra: Partial<LongTaskSpec> = {}): LongTaskSpec => ({
  id: 'task-one',
  prompt: '提示',
  repo: 'fixture-one',
  verifyCommand: 'node verify.mjs',
  expectedFiles: [],
  timeoutMs: 180_000,
  maxTokens: 100_000,
  tier: 'L1',
  ...extra,
});

test('长任务人工耗时必须是正的有限分钟数，保留小数精度', () => {
  for (const humanMinutes of ['5', 0, -1, Number.NaN, Infinity]) {
    const result = LongTaskCatalog.validate(taskOf({ humanMinutes }));
    assert.equal(result.ok, false);
    assert.match(result.errors.join(' '), /humanMinutes/);
  }
  assert.equal(LongTaskCatalog.validate(taskOf({ humanMinutes: 1.5 })).spec?.humanMinutes, 1.5);
});

test('LongTaskCatalog.validate：非对象/非法 id/prompt/repo/verifyCommand 全部报错', () => {
  const nonObject = LongTaskCatalog.validate([]);
  assert.equal(nonObject.ok, false);
  assert.match(nonObject.errors[0] ?? '', /JSON 对象/u);

  const invalid = LongTaskCatalog.validate({
    id: 'BAD ID',
    prompt: '   ',
    repo: '中文',
    verifyCommand: '',
    expectedFiles: [],
    timeoutMs: 180_000,
    maxTokens: 100_000,
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.spec, undefined);
  assert.equal(invalid.errors.length, 4);
});

test('LongTaskCatalog.validate：expectedFiles 非数组/空串/绝对路径/盘符/.. 与空段', () => {
  const notArray = LongTaskCatalog.validate(taskOf({ expectedFiles: 'x' }));
  assert.equal(notArray.ok, false);
  assert.match(notArray.errors.join('\n'), /expectedFiles 必须是非空数组/u);

  const empty = LongTaskCatalog.validate(taskOf({ expectedFiles: [] }));
  assert.equal(empty.ok, true, '空数组是合法的纯代码修复任务');

  const bad = LongTaskCatalog.validate(
    taskOf({
      expectedFiles: ['', '  ', '/abs.txt', 'C:/win.txt', 'a/../b', 'a//b', 'ok.txt', 'ok.txt'],
    }),
  );
  assert.equal(bad.ok, false);
  const text = bad.errors.join('\n');
  assert.match(text, /必须是非空字符串/u);
  assert.match(text, /越界\/绝对路径/u);
});

test('LongTaskCatalog.validate：expectedFiles 反斜杠归一与去重保序', () => {
  const result = LongTaskCatalog.validate(
    taskOf({ expectedFiles: ['a\\b.txt', 'a/b.txt', 'c.txt'] }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.spec?.expectedFiles, ['a/b.txt', 'c.txt']);
});

test('LongTaskCatalog.validate：timeoutMs / maxTokens 的整数与区间，tier 三档', () => {
  const badNumbers = LongTaskCatalog.validate(
    taskOf({ timeoutMs: 1.5, maxTokens: 999 }),
  );
  assert.equal(badNumbers.ok, false);
  assert.match(badNumbers.errors.join('\n'), /timeoutMs 必须是整数毫秒/u);
  assert.match(badNumbers.errors.join('\n'), /maxTokens 必须在/u);

  const outOfRange = LongTaskCatalog.validate(
    taskOf({ timeoutMs: 999, maxTokens: 10_000_001 }),
  );
  assert.equal(outOfRange.ok, false);
  assert.match(outOfRange.errors.join('\n'), /timeoutMs 必须在/u);
  assert.match(outOfRange.errors.join('\n'), /maxTokens 必须在/u);

  const badTier = LongTaskCatalog.validate(taskOf({ tier: 'L9' }));
  assert.equal(badTier.ok, false);
  assert.match(badTier.errors.join('\n'), /tier 必须是 L1\/L2\/L3/u);

  const l2 = LongTaskCatalog.validate(taskOf({ tier: 'L2' }));
  assert.equal(l2.ok, true);
  assert.equal(l2.spec?.tier, 'L2');
  assert.equal(LongTaskCatalog.validate(taskOf())?.spec?.tier, 'L1', '缺省 L1');

  const trimmed = LongTaskCatalog.validate(taskOf({ prompt: '  a  ', verifyCommand: '  node v  ' }));
  assert.equal(trimmed.spec?.prompt, 'a');
  assert.equal(trimmed.spec?.verifyCommand, 'node v');
});

test('LongTaskCatalog.load：缺目录 / 非目录 / 空目录 / 坏 JSON / 重复 id', () => {
  const root = rootOf();
  assert.throws(() => LongTaskCatalog.load(join(root, 'nope')), /任务目录不存在/u);

  const asFile = join(root, 'file-tasks');
  mkdirSync(asFile, { recursive: true });
  writeFileSync(join(asFile, 'tasks'), 'not a dir');
  assert.throws(() => LongTaskCatalog.load(asFile), /任务目录不存在/u);

  const empty = join(root, 'empty');
  mkdirSync(join(empty, 'tasks'), { recursive: true });
  assert.throws(() => LongTaskCatalog.load(empty), /没有 JSON/u);

  const broken = join(root, 'broken');
  mkdirSync(join(broken, 'tasks'), { recursive: true });
  writeFileSync(join(broken, 'tasks', 'a.json'), '{not json');
  assert.throws(() => LongTaskCatalog.load(broken), /JSON 解析失败/u);

  const duplicate = join(root, 'duplicate');
  mkdirSync(join(duplicate, 'tasks'), { recursive: true });
  writeFileSync(join(duplicate, 'tasks', 'a.json'), JSON.stringify(taskOf({ id: 'dup' })));
  writeFileSync(join(duplicate, 'tasks', 'b.json'), JSON.stringify(taskOf({ id: 'dup' })));
  assert.throws(() => LongTaskCatalog.load(duplicate), /重复任务 id/u);
});

test('LongTaskCatalog.load：BOM + 按文件名排序 + 忽略非 json；filter 未知 id 抛错', () => {
  const root = rootOf();
  mkdirSync(join(root, 'tasks'), { recursive: true });
  writeFileSync(join(root, 'tasks', 'b.json'), JSON.stringify(taskOf({ id: 'beta' })));
  writeFileSync(
    join(root, 'tasks', 'a.json'),
    `\uFEFF${JSON.stringify(taskOf({ id: 'alpha', tier: 'L3' }))}`,
  );
  writeFileSync(join(root, 'tasks', 'notes.txt'), 'ignored');

  const specs = LongTaskCatalog.load(root);
  assert.deepEqual(specs.map((spec) => spec.id), ['alpha', 'beta']);
  assert.equal(specs[0]?.tier, 'L3');

  assert.deepEqual(LongTaskCatalog.filter(specs).map((spec) => spec.id), ['alpha', 'beta']);
  assert.deepEqual(LongTaskCatalog.filter(specs, []).length, 2);
  assert.deepEqual(LongTaskCatalog.filter(specs, ['beta']).map((spec) => spec.id), ['beta']);
  assert.throws(() => LongTaskCatalog.filter(specs, ['missing']), /未知任务 id/u);
});

test('LongTaskCatalog.load：非法任务项聚合报错（不静默跳过）', () => {
  const root = rootOf();
  mkdirSync(join(root, 'tasks'), { recursive: true });
  writeFileSync(join(root, 'tasks', 'bad.json'), JSON.stringify({ id: 'x' }));
  assert.throws(() => LongTaskCatalog.load(root), /任务清单非法/u);
});

test('LongTaskRunPlan.parseArgs：等号与空格两种取值形态、布尔旗标与缺省值', () => {
  const options = LongTaskRunPlan.parseArgs(
    [
      '--dry-run',
      '--self-check',
      '--long-horizon',
      '--k=3',
      '--model',
      'm-1',
      '--tasks=./some-dir',
      '--out',
      'report.json',
      '--transcripts=t',
      '--timeout-scale',
      '2',
      '--only',
      'a, b',
    ],
    { tasksDir: 'default-dir' },
  );
  assert.equal(options.k, 3);
  assert.equal(options.dryRun, true);
  assert.equal(options.selfCheck, true);
  assert.equal(options.longHorizon, true);
  assert.equal(options.model, 'm-1');
  assert.equal(options.tasksDir, resolve('./some-dir'));
  assert.equal(options.out, 'report.json');
  assert.equal(options.transcriptsDir, 't');
  assert.equal(options.timeoutScale, 2);
  assert.deepEqual(options.only, ['a', 'b']);

  const defaults = LongTaskRunPlan.parseArgs([], { tasksDir: 'x' });
  assert.equal(defaults.k, 1);
  assert.equal(defaults.timeoutScale, 1);
  assert.equal(defaults.dryRun, false);
  assert.equal(defaults.only, undefined);
});

test('LongTaskRunPlan.parseArgs：未知旗标 / 缺值 / 范围与 only 空项一律 fail-closed', () => {
  assert.throws(() => LongTaskRunPlan.parseArgs(['--mystery'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /未知参数/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--k'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /需要取值/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--k=0'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /--k 必须是正整数/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--k=1.5'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /--k 必须是正整数/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--timeout-scale=0'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /timeout-scale/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--timeout-scale=11'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /timeout-scale/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--timeout-scale=Infinity'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /timeout-scale/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--only='], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /--only 必须是非空 id 列表/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['--only=a,,b'], { tasksDir: 'x' }), { code: 'INVALID_ARGUMENT', message: /--only 必须是非空 id 列表/u });
  assert.throws(() => LongTaskRunPlan.parseArgs(['=x'], { tasksDir: 'x' }), /未知参数/u);
});

test('LongTaskRunPlan.skipReason / dryRunReport：无 key 显式 skip，有 key 放行', () => {
  assert.match(LongTaskRunPlan.skipReason({}) ?? '', /ATTESTKERN_API_KEY 未设置/u);
  assert.match(LongTaskRunPlan.skipReason({ ATTESTKERN_API_KEY: '   ' }) ?? '', /未设置/u);
  assert.equal(LongTaskRunPlan.skipReason({ ATTESTKERN_API_KEY: 'sk-x' }), undefined);

  const withoutModel = LongTaskRunPlan.dryRunReport(
    LongTaskRunPlan.parseArgs(['--dry-run'], { tasksDir: 'd' }),
    [specOf()],
  );
  assert.equal(withoutModel['model'], null);
  const tasks = withoutModel['tasks'] as readonly Record<string, unknown>[];
  assert.equal(tasks[0]?.['id'], 'task-one');
  assert.deepEqual(tasks[0]?.['expectedFiles'], []);

  const withModel = LongTaskRunPlan.dryRunReport(
    LongTaskRunPlan.parseArgs(['--model=m', '--timeout-scale=2'], { tasksDir: 'd' }),
    [specOf({ expectedFiles: ['a.txt'] })],
  );
  assert.equal(withModel['model'], 'm');
  assert.equal(withModel['timeoutScale'], 2);
});

test('LongTaskSessionUsage：坏行/非 model/非数值 usage 跳过，有限数值累加', () => {
  const text = [
    '',
    'not-json',
    JSON.stringify({ type: 'user', payload: {} }),
    JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 10 } } }),
    JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 'oops' } } }),
    JSON.stringify({ type: 'model', payload: { usage: {} } }),
    JSON.stringify({ type: 'model' }),
    JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 32 } } }),
  ].join('\n');
  assert.equal(LongTaskSessionUsage.tokensOfJsonl(text), 42);
  assert.equal(LongTaskSessionUsage.tokensOfJsonl(''), 0);
});

test('LongTaskSessionUsage.read：undefined/缺失/正常/目录占位都返回数字', () => {
  const root = rootOf();
  assert.equal(LongTaskSessionUsage.read(root, undefined), 0);
  assert.equal(LongTaskSessionUsage.read(root, 'missing'), 0);

  const line = JSON.stringify({ type: 'model', payload: { usage: { totalTokens: 7 } } });
  writeFileSync(join(root, 'sess-1.jsonl'), `${line}\n`);
  assert.equal(LongTaskSessionUsage.read(root, 'sess-1'), 7);

  mkdirSync(join(root, 'sess-dir.jsonl'));
  assert.equal(LongTaskSessionUsage.read(root, 'sess-dir'), 0, '读取失败按 0，不抛');
});

test('LongTaskTranscripts：构造即建目录，写入返回绝对路径且运行序号 1 基', () => {
  const root = rootOf();
  const dir = join(root, 'nested', 'transcripts');
  const transcripts = new LongTaskTranscripts(dir);
  assert.equal(transcripts.dir, resolve(dir));

  const first = transcripts.write('task-a', 0, '第一次');
  const second = transcripts.write('task-a', 1, '第二次');
  assert.equal(first, join(resolve(dir), 'task-a__run1.log'));
  assert.equal(second, join(resolve(dir), 'task-a__run2.log'));
  assert.equal(readFileSync(first, 'utf8'), '第一次');
});
