/**
 * shell 策略绕过收口矩阵（M52 安全边界）：命令替换击穿结构性 rm 规则、单 & 绕过
 * 程序级 enforce 名单、网络程序别名缺口——修复前每条用例都是真实绕过。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { DangerousCommands } from '../../src/kernel/adapters/sandbox/dangerousCommands.ts';
import { ShellCommandPolicy } from '../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import { ShellCommandParser } from '../../src/kernel/adapters/tool/shell/shellCommandParser.ts';

test('DangerousCommands：命令替换形态的 rm -f -r 被结构层命中（此前 $(rm 粘连漏检）', () => {
  const judge = new DangerousCommands();
  // 修复前：`$(rm` 不是命令词、短语层只枚举 rm -r -f 字面顺序 ⇒ 全漏。
  assert.notEqual(judge.match('echo $(rm -f -r /)'), null);
  assert.notEqual(judge.match('echo `rm -f -r /`'), null);
  // 对照：普通 echo 无命中。
  assert.equal(judge.match('echo hi'), null);
});

test('DangerousCommands：管道邻接折叠——a| sh 不再漏过 |sh 家族', () => {
  const judge = new DangerousCommands();
  // `a|sh` 命中（旧归一化后 `a| sh` 含「| sh」不命中）。
  assert.notEqual(judge.match('echo a| sh'), null);
});

test('ShellCommandParser：单 & 是分隔符——后续命令成为独立段（此前 enforce 只审第一段）', () => {
  const outcome = new ShellCommandParser().parse('echo hi & del /s /q x');
  assert.ok(outcome.ok, outcome.ok ? 'must parse' : outcome.reason);
  if (outcome.ok) {
    assert.ok(outcome.plan.programs.includes('del'), `programs: ${JSON.stringify(outcome.plan.programs)}`);
    assert.equal(outcome.plan.hasChaining, true);
  }
});

test('ShellCommandParser：&& / || 连续分隔符整体吃掉，不再产生幽灵 token', () => {
  const parser = new ShellCommandParser();
  const chained = parser.parse('echo a && del /s /q x');
  assert.ok(chained.ok, 'chained must parse');
  if (chained.ok) {
    assert.deepEqual(chained.plan.programs, ['echo', 'del']);
    assert.equal(chained.plan.hasChaining, true);
  }
  const orCase = parser.parse('echo a || del /s /q x');
  assert.ok(orCase.ok, '|| must parse');
  if (orCase.ok) {
    assert.deepEqual(orCase.plan.programs, ['echo', 'del']);
  }
});

test('ShellCommandPolicy：enforce 档下单 & 后的禁用程序被拒（此前一字符绕过）', () => {
  const policy = new ShellCommandPolicy({ mode: 'enforce', denyPrograms: ['del'] });
  const verdict = policy.decide('echo hi & del /s /q x');
  assert.notEqual(verdict, undefined, 'del after lone & must be denied in enforce mode');
  // 对照：同命令不含禁用程序时放行。
  assert.equal(new ShellCommandPolicy({ mode: 'enforce', denyPrograms: ['del'] }).decide('echo hi & ls'), undefined);
});

test('ShellCommandPolicy：网络程序名单含宿主二进制（powershell 被 SEC-02 收口识别）', () => {
  const original = process.env['ATTESTKERN_NETWORK_ALLOW'];
  try {
    process.env['ATTESTKERN_NETWORK_ALLOW'] = '1';
    const policy = new ShellCommandPolicy({ mode: 'enforce' });
    // powershell 已入 NETWORK_PROGRAMS：ATTESTKERN_NETWORK_ALLOW 开启时被 SEC-02 判定为网络外联通道。
    const verdict = policy.decide('powershell -c "Invoke-RestMethod http://x"');
    assert.notEqual(verdict, undefined, 'powershell must be recognized as a network program');
  } finally {
    if (original === undefined) delete process.env['ATTESTKERN_NETWORK_ALLOW'];
    else process.env['ATTESTKERN_NETWORK_ALLOW'] = original;
  }
});


test('反斜杠不吞分隔符：`\\&` / `\\|` 仍切段（cmd 语义），后续命令进程序判定', () => {
  const ampersand = new ShellCommandParser().parse('echo hi \\& del /s /q x');
  assert.equal(ampersand.ok, true);
  if (!ampersand.ok) return;
  assert.deepEqual(ampersand.plan.programs, ['echo', 'del']);
  const pipe = new ShellCommandParser().parse('echo hi \\| curl http://x');
  assert.equal(pipe.ok, true);
  if (!pipe.ok) return;
  assert.deepEqual(pipe.plan.programs, ['echo', 'curl']);
  // `\;` 仍是 find -exec 的终止符，不得被切开（否则内层命令解析整体失真）。
  const find = new ShellCommandParser().parse('find . -exec rm -f {} \\;');
  assert.equal(find.ok, true);
  if (!find.ok) return;
  assert.equal(find.plan.segments.length, 1);
});
