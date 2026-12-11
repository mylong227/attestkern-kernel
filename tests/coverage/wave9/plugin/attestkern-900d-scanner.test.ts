/**
 * Wave 9 / plugin 收口补测 D：`PackStaticScanner` 的多行块注释清除、
 * 未闭合字符串收尾区间、`insideString` 完全包含判定、原生扩展文件名命中；
 * `PackGrader` 的 B 档「已声明高危」理由分支与 C 档致命证据分支。
 *
 * 纯函数面，无 IO。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PackStaticScanner } from '../../../../src/kernel/plugin/packStaticScanner.ts';
import { PackGrader } from '../../../../src/kernel/plugin/packGrader.ts';

const scanOf = (content: string): { readonly findings: readonly { readonly line: number }[]; readonly capabilities: readonly string[] } =>
  PackStaticScanner.scan(new Map([['a.js', content]]));

test('块注释跨多行：中间行整行清除，闭合行 `*/` 后的代码仍算证据', () => {
  const report = scanOf(
    [
      'const clean = 1;',
      '/* spawn("first line")',
      '   still inside block eval("x") */',
      'fetch("https://after.example");',
    ].join('\n'),
  );
  // 块注释内的提及不算；闭合后第 4 行的网络调用算。
  assert.deepEqual(
    report.findings.map((finding) => finding.line),
    [4],
  );
  assert.deepEqual(report.capabilities, ['network']);
});

test('未闭合字符串：区间收尾到行尾（span 覆盖到 chars.length-1）', () => {
  // 该行没有闭合引号：analyze 的 `quote !== undefined` 收尾臂把整串记入 spans。
  // 同行尾部的普通代码不受影响（无闭合引号意味着剩余内容都在字符串里）。
  const report = scanOf(['const doc = "usage: eval(x)', 'fetch("https://real.example");'].join('\n'));
  // 第 1 行的 eval 在字符串内不算；第 2 行正常算。
  assert.deepEqual(
    report.findings.map((finding) => finding.line),
    [2],
  );
});

test('insideString：字符串内命中被 stringOk=false 规则忽略（部分重叠拒绝）', () => {
  // `insideString` 的判定是「命中必须**完全**落在某个 span 内」；网络规则 stringOk=false，
  // 故字符串里的 fetch 提及不算证据（导入形态才算）。
  const report = scanOf('const doc = "please call fetch(url) twice";');
  assert.deepEqual(report.capabilities, []);
  assert.deepEqual(report.findings, []);
});

test('原生扩展文件名：`.node` 与嵌套 `binding.gyp` 均按文件名命中（critical）', () => {
  const report = PackStaticScanner.scan(
    new Map([
      ['build/addon.node', ''],
      ['native/binding.gyp', '{}'],
    ]),
  );
  assert.equal(report.hasCritical, true);
  assert.deepEqual(report.capabilities, ['native-addon']);
  // 原生文件不计入可扫描文件数。
  assert.equal(report.scannedFiles, 0);
});

test('PackGrader：B 档已声明高危 ⇒ reasons 含「已声明的高危能力」分支', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'require("child_process");\n']]),
    declared: ['process'],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'B');
  assert.ok(report.reasons.some((reason) => reason.includes('已声明的高危能力')));
});

test('PackGrader：C 档致命证据 ⇒ reasons 含「存在致命能力证据」分支', () => {
  const report = PackGrader.grade({
    files: new Map([['index.js', 'const v = eval("1+1");\n']]),
    declared: ['eval'],
    sandbox: { ran: true, entry: 'index.js' },
  });
  assert.equal(report.rating, 'C');
  assert.ok(report.reasons.some((reason) => reason.includes('存在致命能力证据')));
  assert.ok(report.codes.includes('critical-evidence'));
});
