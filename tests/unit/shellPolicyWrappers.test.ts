/**
 * CR4（R3-U5）：`shell` 命令策略识别**包裹后的实际命令**，并与回合 diff 解释器清单同源。
 *
 * 旧实现只按 `plan.programs`（命令段第一个词）判定：`cmd /c curl …`、
 * `powershell -Command "Remove-Item …"`、`(del /s /q x)` 的外层程序名是宿主解释器/分组，
 * deny/allow 名单与网络外联名单一个都命中不了——一行包裹绕过整层策略。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellCommandPolicy } from '../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import { TurnDiffHooks } from '../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { ShellInterpreter } from '../../src/kernel/util/shellInterpreter.ts';

const enforce = (options: {
  readonly denyPrograms?: readonly string[];
  readonly allowPrograms?: readonly string[];
}): ShellCommandPolicy => new ShellCommandPolicy({ mode: 'enforce', ...options });

test('CR4/R3-U5：`cmd /c` 包裹后的禁用程序被拒（此前只看外层 cmd）', () => {
  const policy = enforce({ denyPrograms: ['del'] });
  assert.notEqual(policy.decide('cmd /c "del /s /q build"'), undefined);
  assert.equal(policy.decide('cmd /c "echo hi"'), undefined, '对照：未命中的内层命令放行');
});

test('CR4/R3-U5：`powershell -Command` 包裹后的程序按内层判定', () => {
  const policy = enforce({ denyPrograms: ['remove-item'] });
  assert.notEqual(policy.decide('powershell -Command "Remove-Item -Recurse dist"'), undefined);
  assert.notEqual(policy.decide('pwsh -c "remove-item -recurse dist"'), undefined);
  assert.equal(policy.decide('powershell -c "Get-ChildItem"'), undefined);
});

test('CR4/R3-U5：括号分组 `(del …)` 按内层程序判定', () => {
  const policy = enforce({ denyPrograms: ['del'] });
  assert.notEqual(policy.decide('(del /s /q x)'), undefined);
  assert.equal(policy.decide('(echo hi)'), undefined);
});

test('CR4/R3-U5：白名单档同样看内层（`cmd /c curl` 不在白名单即拒）', () => {
  const policy = enforce({ allowPrograms: ['echo', 'cmd'] });
  assert.notEqual(policy.decide('cmd /c "curl http://x"'), undefined);
  assert.equal(policy.decide('cmd /c "echo hi"'), undefined, '白名单同时含外层与内层程序时放行');
});

test('CR4/R3-U5：包裹层无法结构化解析 ⇒ fail-closed（enforce 拒绝 / audit 只记录）', () => {
  assert.notEqual(enforce({}).decide('bash -c "echo \'unterminated"'), undefined);
  const audit = new ShellCommandPolicy({ mode: 'audit' });
  assert.equal(audit.decide('bash -c "echo \'unterminated"'), undefined);
});

test('CR4/R3-U5：解释器清单是单一来源——`ShellInterpreter.NAMES` 每一项都被回合 diff 判为 mutate', () => {
  for (const name of ShellInterpreter.NAMES) {
    assert.equal(
      TurnDiffHooks.classifyShell(`${name} run`).kind,
      'mutate',
      `${name} 必须是解释器（回合 diff 与命令策略共用同一份名单）`,
    );
  }
  // 策略侧用的也是同一份名字表。
  assert.equal(ShellInterpreter.isInterpreter(ShellInterpreter.normalizeProgram('C:\\Windows\\System32\\cmd.exe')), true);
  assert.equal(ShellInterpreter.appearsIn('bash build.sh'), true);
  assert.equal(ShellInterpreter.appearsIn('ls -la'), false);
});
