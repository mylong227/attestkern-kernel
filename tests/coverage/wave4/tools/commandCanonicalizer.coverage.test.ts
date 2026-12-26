/**
 * 覆盖补测：`adapters/approval/commandCanonicalizer.ts`（命令规范化 / 无损审批缓存键）。
 *
 * 纯字符串运算，不执行任何命令、不碰文件系统：
 * - `tokenizeShell`：引号（单/双/未闭合）、反斜杠转义（含行尾）、空白折叠；
 * - `canonicalizeCommand`：POSIX shell 去包装（严格开关序列 / 复合降级）、
 *   powershell / cmd 降级标记、空命令；
 * - `cacheKeyOf`：无损键（引号/转义/元字符不折叠）与严格去包装；
 * - `scanShell`：原子模式（literal/single/double/escape/operator）、`&&`/`||` 双字符元字符；
 * - `canonicalKeyOf`：稳定字符串表示。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  CMD_SCRIPT_MARKER,
  CommandCanonicalizer,
  POWERSHELL_SCRIPT_MARKER,
  SHELL_SCRIPT_MARKER,
  commandCanonicalizer,
} from '../../../../src/kernel/adapters/approval/commandCanonicalizer.ts';

const plain = (): CommandCanonicalizer => new CommandCanonicalizer();

test('tokenizeShell：空白折叠、引号去壳、转义与未闭合引号', () => {
  const canonicalizer = plain();
  assert.deepEqual(canonicalizer.tokenizeShell(''), []);
  assert.deepEqual(canonicalizer.tokenizeShell('   '), []);
  assert.deepEqual(canonicalizer.tokenizeShell('  a   b '), ['a', 'b']);
  assert.deepEqual(canonicalizer.tokenizeShell('bash -lc "echo hi"'), ['bash', '-lc', 'echo hi']);
  assert.deepEqual(canonicalizer.tokenizeShell(`echo 'a b' c`), ['echo', 'a b', 'c']);
  // 反斜杠转义：被转义的空白不构成词边界；行尾单个反斜杠保留。
  assert.deepEqual(canonicalizer.tokenizeShell('a\\ b'), ['a b']);
  assert.deepEqual(canonicalizer.tokenizeShell('a\\ '), ['a ']);
  assert.deepEqual(canonicalizer.tokenizeShell('a\\'), ['a\\']);
  // 空引号产生空词元（opened 标记），未闭合引号把剩余内容收进最后一个词元。
  assert.deepEqual(canonicalizer.tokenizeShell('""'), ['']);
  assert.deepEqual(canonicalizer.tokenizeShell('a"b'), ['ab']);
  assert.deepEqual(canonicalizer.tokenizeShell('a"b c"d'), ['ab cd']);
  assert.deepEqual(canonicalizer.tokenizeShell(`a'b c'd`), ['ab cd']);
  assert.deepEqual(canonicalizer.tokenizeShell('echo "unclosed'), ['echo', 'unclosed']);
  assert.deepEqual(canonicalizer.tokenizeShell('a\tb'), ['a', 'b']);
});

test('canonicalizeCommand：空命令返回空数组', () => {
  assert.deepEqual(plain().canonicalizeCommand(''), []);
  assert.deepEqual(plain().canonicalizeCommand('   '), []);
});

test('canonicalizeCommand：POSIX shell 去包装（严格开关序列）', () => {
  const canonicalizer = plain();
  assert.deepEqual(canonicalizer.canonicalizeCommand('bash -lc "echo hi"'), ['echo', 'hi']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`bash -c "echo hi"`), ['echo', 'hi']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`/bin/sh -c "echo hi"`), ['echo', 'hi']);
  assert.deepEqual(canonicalizer.canonicalizeCommand('C:/Windows/bash.EXE -cl "x"'), ['x']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`fish -c "x"`), ['x']);
  // 中间词元必须全部以 '-' 开头：`foo` 不是开关 ⇒ 不去包装。
  assert.deepEqual(canonicalizer.canonicalizeCommand('bash foo -c "x"'), ['bash', 'foo', '-c', 'x']);
  // 没有脚本开关 ⇒ 不去包装。
  assert.deepEqual(canonicalizer.canonicalizeCommand('bash -x script.sh'), ['bash', '-x', 'script.sh']);
  // 词元不足 3 个。
  assert.deepEqual(canonicalizer.canonicalizeCommand('bash -c'), ['bash', '-c']);
  // 非 shell 程序原样返回。
  assert.deepEqual(canonicalizer.canonicalizeCommand('node --test'), ['node', '--test']);
});

test('canonicalizeCommand：复合脚本 / 空脚本降级为标记 + 原文', () => {
  const canonicalizer = plain();
  assert.deepEqual(canonicalizer.canonicalizeCommand(`bash -c "echo hi && ls"`), [
    SHELL_SCRIPT_MARKER,
    'bash',
    'echo hi && ls',
  ]);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`bash -c "a | b"`), [
    SHELL_SCRIPT_MARKER,
    'bash',
    'a | b',
  ]);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`bash -c ""`), [SHELL_SCRIPT_MARKER, 'bash', '']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`bash -c "   "`), [SHELL_SCRIPT_MARKER, 'bash', '']);
});

test('canonicalizeCommand：powershell / cmd 形态', () => {
  const canonicalizer = plain();
  assert.deepEqual(
    canonicalizer.canonicalizeCommand('powershell -Command "Get-ChildItem -Path ."'),
    [POWERSHELL_SCRIPT_MARKER, 'Get-ChildItem -Path .'],
  );
  assert.deepEqual(canonicalizer.canonicalizeCommand('pwsh -NoProfile -Command "x y"'), [
    POWERSHELL_SCRIPT_MARKER,
    'x y',
  ]);
  assert.deepEqual(canonicalizer.canonicalizeCommand('pwsh -c "echo x"'), [
    POWERSHELL_SCRIPT_MARKER,
    'echo x',
  ]);
  // -EncodedCommand 无法规范化 ⇒ 原样返回。
  assert.deepEqual(canonicalizer.canonicalizeCommand('pwsh -EncodedCommand ZQBjAGgAbwA='), [
    'pwsh',
    '-EncodedCommand',
    'ZQBjAGgAbwA=',
  ]);
  // 只有程序名 / -Command 后无脚本 ⇒ 原样返回。
  assert.deepEqual(canonicalizer.canonicalizeCommand('powershell'), ['powershell']);
  assert.deepEqual(canonicalizer.canonicalizeCommand('pwsh -Command'), ['pwsh', '-Command']);
  assert.deepEqual(canonicalizer.canonicalizeCommand('pwsh -NoLogo -NoProfile'), [
    'pwsh',
    '-NoLogo',
    '-NoProfile',
  ]);

  assert.deepEqual(canonicalizer.canonicalizeCommand(`cmd /c "dir"`), [CMD_SCRIPT_MARKER, 'dir']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`cmd /k "dir"`), [CMD_SCRIPT_MARKER, 'dir']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`cmd /d /s /c "dir /b"`), [
    CMD_SCRIPT_MARKER,
    'dir /b',
  ]);
  // /c 后无脚本 / 无 /c 开关 ⇒ 原样返回。
  assert.deepEqual(canonicalizer.canonicalizeCommand('cmd /c'), ['cmd', '/c']);
  assert.deepEqual(canonicalizer.canonicalizeCommand(`cmd /x "dir"`), ['cmd', '/x', 'dir']);
  assert.deepEqual(canonicalizer.canonicalizeCommand('cmd'), ['cmd']);
});

test('canonicalKeyOf：稳定字符串表示', () => {
  const canonicalizer = plain();
  assert.equal(canonicalizer.canonicalKeyOf(['a', 'b']), 'a b');
  assert.equal(canonicalizer.canonicalKeyOf([]), '');
  assert.equal(canonicalizer.canonicalKeyOf(['bash -lc "x"']), 'bash -lc "x"');
});

test('cacheKeyOf：空命令为空串；严格去包装保持等价', () => {
  const canonicalizer = plain();
  assert.equal(canonicalizer.cacheKeyOf(''), '');
  assert.equal(canonicalizer.cacheKeyOf('   '), '');
  const bare = canonicalizer.cacheKeyOf('echo hi');
  assert.equal(canonicalizer.cacheKeyOf(`bash -lc "echo hi"`), bare);
  assert.equal(canonicalizer.cacheKeyOf(`bash -c "echo hi"`), bare);
  assert.equal(canonicalizer.cacheKeyOf(`/bin/sh -c "echo hi"`), bare);
  assert.equal(canonicalizer.cacheKeyOf('echo   hi'), bare);
  // 非严格包装形态不去包装。
  assert.notEqual(canonicalizer.cacheKeyOf(`bash foo -c "x"`), canonicalizer.cacheKeyOf('x'));
  // 脚本内部有复合结构 ⇒ 保留包装原文（不与裸命令同键）。
  assert.notEqual(
    canonicalizer.cacheKeyOf(`bash -c "echo hi && ls"`),
    canonicalizer.cacheKeyOf('echo hi && ls'),
  );
  // 空白脚本 ⇒ trim 后为空，仍保留包装词元。
  assert.notEqual(canonicalizer.cacheKeyOf(`bash -c "   "`), canonicalizer.cacheKeyOf('bash'));
});

test('cacheKeyOf：引号 / 转义 / 元字符结构不折叠（审批缓存键安全边界）', () => {
  const canonicalizer = plain();
  assert.notEqual(
    canonicalizer.cacheKeyOf(`echo 'a && rm -rf ~'`),
    canonicalizer.cacheKeyOf('echo a && rm -rf ~'),
  );
  assert.notEqual(
    canonicalizer.cacheKeyOf(`bash -lc 'echo hi && rm -rf ~'`),
    canonicalizer.cacheKeyOf('echo hi'),
  );
  assert.notEqual(canonicalizer.cacheKeyOf(`echo 'a'`), canonicalizer.cacheKeyOf('echo a'));
  assert.notEqual(canonicalizer.cacheKeyOf('echo a\\ b'), canonicalizer.cacheKeyOf('echo a b'));
  assert.notEqual(canonicalizer.cacheKeyOf('echo a&b'), canonicalizer.cacheKeyOf('echo a&&b'));
  // 同一命令稳定复现。
  assert.equal(canonicalizer.cacheKeyOf('echo "x y"'), canonicalizer.cacheKeyOf('echo "x y"'));
});

test('scanShell：原子模式（literal / single / double / escape / operator）', () => {
  const canonicalizer = plain();
  assert.deepEqual(canonicalizer.scanShell(''), []);
  assert.deepEqual(canonicalizer.scanShell('   '), []);
  assert.deepEqual(canonicalizer.scanShell('ab'), [
    { atoms: [{ mode: 'literal', text: 'ab' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell(`a'b c'd`), [
    {
      atoms: [
        { mode: 'literal', text: 'a' },
        { mode: 'single', text: 'b c' },
        { mode: 'literal', text: 'd' },
      ],
    },
  ]);
  assert.deepEqual(canonicalizer.scanShell('"a\\"b"'), [
    { atoms: [{ mode: 'double', text: 'a\\"b' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('\\a'), [
    { atoms: [{ mode: 'escape', text: 'a' }] },
  ]);
  // 行尾孤立反斜杠落成 literal（转义分支要求 i+1 < length）。
  assert.deepEqual(canonicalizer.scanShell('a\\'), [
    { atoms: [{ mode: 'literal', text: 'a\\' }] },
  ]);
  // 未闭合引号：把剩余内容收进最后一个原子。
  assert.deepEqual(canonicalizer.scanShell(`'abc`), [
    { atoms: [{ mode: 'single', text: 'abc' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('"abc'), [
    { atoms: [{ mode: 'double', text: 'abc' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('""'), [
    { atoms: [{ mode: 'double', text: '' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('a\nb\tc\rd'), [
    { atoms: [{ mode: 'literal', text: 'a' }] },
    { atoms: [{ mode: 'literal', text: 'b' }] },
    { atoms: [{ mode: 'literal', text: 'c' }] },
    { atoms: [{ mode: 'literal', text: 'd' }] },
  ]);
});

test('scanShell：元字符单独成词元（&& / || 合并，单字符与行尾边界）', () => {
  const canonicalizer = plain();
  const operator = (text: string): { atoms: { mode: string; text: string }[] } => ({
    atoms: [{ mode: 'operator', text }],
  });
  assert.deepEqual(canonicalizer.scanShell('x&&y'), [
    { atoms: [{ mode: 'literal', text: 'x' }] },
    operator('&&'),
    { atoms: [{ mode: 'literal', text: 'y' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('x||y'), [
    { atoms: [{ mode: 'literal', text: 'x' }] },
    operator('||'),
    { atoms: [{ mode: 'literal', text: 'y' }] },
  ]);
  assert.deepEqual(canonicalizer.scanShell('x|y'), [
    { atoms: [{ mode: 'literal', text: 'x' }] },
    operator('|'),
    { atoms: [{ mode: 'literal', text: 'y' }] },
  ]);
  // 行尾元字符：next 不存在时按单字符算子处理。
  assert.deepEqual(canonicalizer.scanShell('x|'), [
    { atoms: [{ mode: 'literal', text: 'x' }] },
    operator('|'),
  ]);
  assert.deepEqual(canonicalizer.scanShell('x&'), [
    { atoms: [{ mode: 'literal', text: 'x' }] },
    operator('&'),
  ]);
  for (const ch of [';', '(', ')', '<', '>', '`']) {
    assert.deepEqual(
      canonicalizer.scanShell(`x${ch}y`),
      [
        { atoms: [{ mode: 'literal', text: 'x' }] },
        operator(ch),
        { atoms: [{ mode: 'literal', text: 'y' }] },
      ],
      ch,
    );
  }
  // 行首元字符（flush 空词元不产生空词）。
  assert.deepEqual(canonicalizer.scanShell('&&x'), [operator('&&'), { atoms: [{ mode: 'literal', text: 'x' }] }]);
});

test('默认共享实例：无状态，重复调用结果一致', () => {
  assert.deepEqual(commandCanonicalizer.canonicalizeCommand('bash -lc "npm test"'), ['npm', 'test']);
  assert.equal(
    commandCanonicalizer.cacheKeyOf('bash -lc "npm test"'),
    commandCanonicalizer.cacheKeyOf('npm test'),
  );
  assert.deepEqual(
    plain().canonicalizeCommand('bash -lc "npm test"'),
    commandCanonicalizer.canonicalizeCommand('bash -lc "npm test"'),
  );
});
