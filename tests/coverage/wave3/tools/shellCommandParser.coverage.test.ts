/**
 * 覆盖补测：`adapters/tool/shell/shellCommandParser.ts`（单遍字符扫描 + 段/程序解析）。
 *
 * 目标是把每个扫描分支都走一遍：引号（单/双/未闭合）、转义、命令替换（`$(` / 反引号）、
 * 重定向（含 `2>&1` 的 `&` 例外）、串联符（`&` / `&&` / `||` / `;` / 换行）、括号深度、
 * 空段 / 空命令 / 以分隔符结尾的 fail-closed，以及环境变量前缀与去引号程序名。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ShellCommandParser } from '../../../../src/kernel/adapters/tool/shell/shellCommandParser.ts';

const parser = new ShellCommandParser();

/** 解析成功时取计划；失败直接让用例红。 */
const planOf = (command: string) => {
  const outcome = parser.parse(command);
  if (!outcome.ok) assert.fail(`期望解析成功：${command}（实际：${outcome.reason}）`);
  return outcome.plan;
};

/** 解析失败时取原因。 */
const reasonOf = (command: string): string => {
  const outcome = parser.parse(command);
  if (outcome.ok) assert.fail(`期望解析失败：${command}`);
  return outcome.reason;
};

test('基础：单段命令 / 程序名 / 三段标记全为 false', () => {
  assert.deepEqual(planOf('echo hi'), {
    segments: ['echo hi'],
    programs: ['echo'],
    hasSubstitution: false,
    hasRedirection: false,
    hasChaining: false,
  });
});

test('NUL / 空命令 / 纯空白：fail-closed', () => {
  assert.match(reasonOf('echo \u0000x'), /NUL/);
  assert.match(reasonOf(''), /命令为空/);
  assert.match(reasonOf('   '), /命令为空/);
});

test('引号：单/双引号内分隔符不算分隔（引号原样保留在段里）', () => {
  assert.deepEqual(planOf('echo "a;b|c"').segments, ['echo "a;b|c"']);
  assert.deepEqual(planOf("echo 'a;b|c'").segments, ["echo 'a;b|c'"]);
  assert.equal(planOf('echo "a b" c').programs[0], 'echo');
});

test('引号未闭合：单引号 / 双引号各自可读', () => {
  assert.match(reasonOf("echo 'a"), /引号未闭合（单引号）/);
  assert.match(reasonOf('echo "a'), /引号未闭合（双引号）/);
});

test('转义：反斜杠后字符原样进 buffer（引号外），单引号内反斜杠不算转义', () => {
  assert.deepEqual(planOf('echo a\\ b').segments, ['echo a\\ b']);
  assert.deepEqual(planOf("echo 'a\\b'").segments, ["echo 'a\\b'"]);
  // 行尾孤立反斜杠不抛错（escaped 状态随扫描结束）。
  assert.deepEqual(planOf('echo a\\').segments, ['echo a\\']);
  // 程序名 token 自身含转义：firstToken 的转义分支与反斜杠分支。
  assert.deepEqual(planOf('a\\ b').programs, ['a\\ b']);
});

test('命令替换：$() / 反引号（引号内也算）；单引号内反引号不算', () => {
  assert.equal(planOf('echo $(date)').hasSubstitution, true);
  assert.equal(planOf('echo `date`').hasSubstitution, true);
  assert.equal(planOf('echo "$(date)"').hasSubstitution, true);
  assert.equal(planOf("echo '`date`'").hasSubstitution, false);
  // 裸 `$` 不构成替换。
  assert.equal(planOf('echo $HOME').hasSubstitution, false);
});

test('重定向：< > 置 hasRedirection；2>&1 / &> 中的 & 不当分隔符', () => {
  const out = planOf('echo hi > out.txt');
  assert.equal(out.hasRedirection, true);
  assert.equal(out.hasChaining, false);
  assert.deepEqual(out.programs, ['echo']);

  const input = planOf('cat < a.txt');
  assert.equal(input.hasRedirection, true);

  for (const command of ['cmd 2>&1', 'cmd &> log.txt', 'cmd >& log.txt']) {
    const plan = planOf(command);
    assert.equal(plan.hasRedirection, true, command);
    assert.equal(plan.hasChaining, false, `重定向复合符里的 & 不是分隔符：${command}`);
    assert.deepEqual(plan.segments, [command], command);
  }
});

test('分隔符：| / ; / & / && / || / 换行 / CR 都切段并置 hasChaining', () => {
  const pipe = planOf('a | b');
  assert.deepEqual(pipe.programs, ['a', 'b']);
  assert.equal(pipe.hasChaining, true);

  const semi = planOf('a;b');
  assert.deepEqual(semi.segments, ['a', 'b']);
  assert.equal(semi.hasChaining, true);

  for (const command of ['a & b', 'a && b', 'a || b', 'a &&& b', 'a |& b']) {
    const plan = planOf(command);
    assert.deepEqual(plan.programs, ['a', 'b'], `连续分隔符必须整体吃掉：${command}`);
    assert.equal(plan.hasChaining, true, command);
  }

  const multi = planOf('a\nb\rc');
  assert.deepEqual(multi.segments, ['a', 'b', 'c']);
});

test('分隔符边界：空段 / 空命令 / 以分隔符结尾都 fail-closed', () => {
  assert.match(reasonOf('a && && b'), /存在空命令段/);
  assert.match(reasonOf('; a'), /存在空命令段/);
  assert.match(reasonOf('a && '), /命令以分隔符结尾/);
  assert.match(reasonOf('a;'), /命令以分隔符结尾/);
});

test('括号深度：括号内的分隔符不切段（顶层才切）', () => {
  const plan = planOf('(echo a; echo b)');
  assert.deepEqual(plan.segments, ['(echo a; echo b)']);
  assert.equal(plan.hasChaining, false);
  // 多余的右括号不下溢。
  assert.deepEqual(planOf('echo )').segments, ['echo )']);
});

test('程序名：剥离环境变量前缀 / 带路径 / 去一层引号', () => {
  assert.deepEqual(planOf('FOO=bar node x').programs, ['node']);
  assert.deepEqual(planOf('A=1 B=2 /usr/bin/env x').programs, ['/usr/bin/env']);
  assert.deepEqual(planOf('"my tool" x').programs, ['my tool']);
  assert.deepEqual(planOf("'my tool' x").programs, ['my tool']);
  assert.deepEqual(planOf('FOO=bar "my tool" x').programs, ['my tool']);
});

test('程序名缺失：纯环境变量赋值（无命令）fail-closed', () => {
  assert.match(reasonOf('FOO=bar'), /命令段无可执行程序/);
  assert.match(reasonOf('A=1 B=2'), /命令段无可执行程序/);
});

test('引号包裹的整段与空引号程序名（去引号后为空串）', () => {
  // `""` 去引号后是空串 ⇒ 没有可执行程序。
  assert.match(reasonOf('"" x'), /命令段无可执行程序/);
  // 引号内带空格的程序名保留空格。
  assert.equal(planOf("'/bin/my app' --flag").programs[0], '/bin/my app');
});
