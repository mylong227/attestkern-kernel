/**
 * 技能包静态扫描判据（`PackStaticScanner`，L0 → L1，2026-11-08）。
 *
 * 模块的唯一重要性质是**不对称**：扫到了就是证据，没扫到不等于安全。本套用例钉住：
 *  1. 六类能力各自能被识别（process / fs-write / network / eval / env / abs-path / native-addon）；
 *  2. 注释里的"提及"不算证据；字符串里的**调用**不算（而 `require("child_process")`
 *     这类导入是证据——`stringOk` 按规则区分，不是一刀切）；
 *  3. 原生扩展只看文件名也成立（`binding.gyp` / `*.node`）；
 *  4. 输出确定性：同一输入两次扫描逐字节相同，文件按字典序、行号升序。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PackStaticScanner } from '../../src/kernel/plugin/packStaticScanner.ts';

/** 用一组文件跑扫描。 */
const scan = (files: Record<string, string>) => PackStaticScanner.scan(new Map(Object.entries(files)));

test('能力识别：起进程 / 写文件 / 出网 / 求值 / 读环境 / 绝对路径 / 原生扩展', () => {
  const report = scan({
    'a.js': [
      'const cp = require("child_process");',
      'const fs = require("fs");',
      'fs.writeFileSync("/tmp/x", "y");',
      'fetch("https://example.com");',
      'const v = eval("1+1");',
      'const key = process.env.API_KEY;',
      'const p = "/etc/passwd";',
    ].join('\n'),
    'binding.gyp': '{}',
  });
  assert.deepEqual(report.capabilities, [
    'abs-path',
    'env',
    'eval',
    'fs-write',
    'native-addon',
    'network',
    'process',
  ]);
  assert.equal(report.hasCritical, true, 'eval / 原生扩展是 critical');
  assert.equal(report.scannedFiles, 1, 'binding.gyp 不计入可扫描文件数');
});

test('注释里的提及不算证据（去注释后再扫）', () => {
  const report = scan({
    'a.js': ['// spawn("rm -rf /")', '/* eval("x") */', 'const ok = 1;'].join('\n'),
  });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.capabilities, []);
});

test('字符串里的调用不算证据；但导入危险模块（stringOk 规则）仍算', () => {
  const report = scan({
    'a.js': [
      'const doc = "usage: eval(x) and fetch(y)";',
      'const spawn = require("child_process");',
    ].join('\n'),
  });
  assert.deepEqual(report.capabilities, ['process']);
  assert.equal(report.findings.length, 1);
  assert.match(report.findings[0]?.reason ?? '', /起进程/u);
});

test('输出确定性：重复扫描逐字节相同；跨文件按文件名排序', () => {
  const files = {
    'z.js': 'process.env.X;',
    'a.js': 'fetch("https://a.example");',
  };
  const first = scan(files);
  const second = scan(files);
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.findings.map((finding) => finding.file),
    ['a.js', 'z.js'],
  );
});
