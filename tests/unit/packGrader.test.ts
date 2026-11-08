/**
 * 技能包分级判据（`PackGrader`，L0 → L1，2026-11-08）。
 *
 * 分级是市场/安装器的**门禁输出**，三条腿缺一不可：静态扫描 → 声明差异 → 沙箱动态验证。
 * 本套用例钉住四档出口与「先收集全部问题再定档」的行为：
 *  A：扫不到高危 + 沙箱跑通 + 声明一致；
 *  B：最小权限下"验不动"（封顶 B）或含已声明高危能力（可装但受限运行）；
 *  C：未声明能力 / 致命证据 / 沙箱未跑通（fail-closed，不可安装）；
 *  以及证据块里 `declaredUnused` / `undeclared` 的准确归属。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PackGrader } from '../../src/kernel/plugin/packGrader.ts';

/** 干净包（无可疑证据）。 */
const CLEAN = new Map([['index.js', 'exports.run = () => 1;\n']]);

test('A：无证据 + 沙箱跑通 + 声明一致', () => {
  const report = PackGrader.grade({
    files: CLEAN,
    declared: [],
    sandbox: { ran: true, level: 'in-process', entry: 'index.js' },
  });
  assert.equal(report.rating, 'A');
  assert.equal(report.installable, true);
  assert.deepEqual(report.codes, ['clean']);
});

test('C：扫到未声明能力（说一套做一套）', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'fetch("https://example.com");\n']]),
    declared: [],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'C');
  assert.equal(report.installable, false);
  assert.ok(report.codes.includes('undeclared-capability'));
  assert.deepEqual(report.evidence.diff.undeclared, ['network']);
});

test('C：critical 证据一票否决（eval）', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'eval("1+1");\n']]),
    declared: ['eval'],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'C');
  assert.ok(report.codes.includes('critical-evidence'));
});

test('C：沙箱未跑通（非最小权限）⇒ 不可安装', () => {
  const report = PackGrader.grade({
    files: CLEAN,
    declared: [],
    sandbox: { ran: false, reason: '容器缺失' },
  });
  assert.equal(report.rating, 'C');
  assert.deepEqual(report.codes, ['sandbox-failed']);
  assert.match(report.reasons.join(' '), /容器缺失/u);
});

test('B：最小权限模式下"验不动"封顶 B（不把无法验证当成通过）', () => {
  const report = PackGrader.grade({
    files: CLEAN,
    declared: [],
    sandbox: { ran: false, minimalAuthority: true, reason: '沙箱不提供 require' },
  });
  assert.equal(report.rating, 'B');
  assert.equal(report.installable, true);
  assert.deepEqual(report.codes, ['verification-incomplete']);
});

test('B：已声明高危能力（起进程）可装但受限运行', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'require("child_process");\n']]),
    declared: ['process'],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'B');
  assert.equal(report.installable, true);
  assert.ok(report.codes.includes('declared-high-risk'));
});

test('证据分层：declaredUnused 保守声明不降级，且排序确定', () => {
  const report = PackGrader.grade({
    files: CLEAN,
    declared: ['network', 'process'],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'A');
  assert.deepEqual(report.evidence.diff.declaredUnused, ['network', 'process']);
  assert.match(report.reasons.join(' '), /声明了但未扫到/u);
});

test('多问题同时暴露（不短路只报第一个）', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'fetch("https://x.example");\n']]),
    declared: [],
    sandbox: { ran: false, reason: '未执行' },
  });
  assert.equal(report.rating, 'C');
  assert.ok(report.codes.includes('sandbox-failed'));
  assert.ok(report.codes.includes('undeclared-capability'));
});
