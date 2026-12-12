/**
 * 危险命令「结构层」判定回归（2026-11-08 审计 P1-3）。
 *
 * 缺陷形态：规则表只枚举字面顺序（`rm -rf` / `rm -fr` / `rm -r -f` …），而旗标是集合语义——
 * `rm -f -r`、`rm --recursive -f`、`rm -r --force` 等等价写法全部绕过 policy/restricted 档。
 *
 * 判据：任何「递归 + 强制」的 `rm` 调用都必须命中；不含强制或不含递归的 `rm` 不得误拦。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DangerousCommands } from '../../src/kernel/adapters/sandbox/dangerousCommands.ts';

const commands = new DangerousCommands();

const DENIED = [
  'rm -rf /tmp/x',
  'rm -fr /tmp/x',
  'rm -f -r /tmp/x',
  'rm -r -f /tmp/x',
  'rm -Rf /tmp/x',
  'rm -fR /tmp/x',
  'rm --recursive --force /tmp/x',
  'rm --force --recursive /tmp/x',
  'rm --recursive -f /tmp/x',
  'rm -r --force /tmp/x',
  'rm /tmp/x -rf',
  'sudo rm -f -r /',
  'cd /tmp && rm -f -r ./x',
  'rm -f -r ./x; echo done',
  '/bin/rm -f -r /tmp/x',
  'busybox rm -f -r /tmp/x',
];

const ALLOWED = [
  'rm -r /tmp/dir',
  'rm -f file.txt',
  'ls -la',
  'echo "rm is dangerous"',
  'rm file.txt',
  // `--` 之后一律视为路径：`-rf` / `--force` 是文件名，不是旗标。
  'rm -- -rf /tmp/dir',
  'rm -r -- --force',
];

test('「递归 + 强制」的 rm 任意书写顺序都必须命中', () => {
  for (const command of DENIED) {
    assert.notEqual(commands.match(command), null, `应命中危险规则：${command}`);
  }
});

test('缺递归或缺强制的 rm 不得误拦', () => {
  for (const command of ALLOWED) {
    assert.equal(commands.match(command), null, `不应命中：${command}`);
  }
});

test('结构层命中给出可读短语（便于拒绝理由归因）', () => {
  assert.equal(commands.match('rm -f -r /tmp/x'), 'rm(recursive+force)');
});

test('短语表命中优先于结构层（保持既有拒绝理由不变）', () => {
  assert.equal(commands.match('rm -rf /tmp/x'), 'rm -rf');
});

test('引号包裹程序名/旗标不得绕过黑名单（cmd 与 bash 都会去引号执行）', () => {
  for (const command of [
    '"rm" -rf /tmp/x',
    "'rm' -f -r /tmp/x",
    '"del" /s /q C:\\Temp',
    'powershell "-command" "Remove-Item -Recurse x"',
  ]) {
    assert.notEqual(commands.match(command), null, `引号形态必须命中：${command}`);
  }
});
