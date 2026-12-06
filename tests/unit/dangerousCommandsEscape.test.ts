/**
 * 命令黑名单的转义形态（security-sandbox F7）。
 *
 * `restricted/policy` 档只用文本黑名单，`cmd` 的 `^` 与 POSIX 反斜杠转义可把
 * `rm -rf` 写成 `r^m -rf` / `\r\m -rf` 绕过。匹配器先还原再匹配（fail-closed：多拦不算错）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DangerousCommands } from '../../src/kernel/adapters/sandbox/dangerousCommands.ts';

test('cmd 脱字符转义：r^m -rf / 仍命中 rm -rf', () => {
  const rules = new DangerousCommands();
  assert.equal(rules.match('r^m -rf /'), 'rm -rf');
});

test('POSIX 反斜杠转义：\\rm -rf / 仍命中 rm -rf', () => {
  const rules = new DangerousCommands();
  assert.equal(rules.match('\\rm -rf /'), 'rm -rf');
});

test('无转义的正常命令仍按原规则匹配；普通命令不误报', () => {
  const rules = new DangerousCommands();
  assert.equal(rules.match('rm -rf /'), 'rm -rf');
  assert.equal(rules.match('ls -la'), null);
  assert.equal(rules.match('git status'), null);
});
