/**
 * 宿主命令构造回归（2026-11-08 审计 P0：容器 / WSL bwrap 包装命令经 `cmd.exe` 二次解析逃逸）。
 *
 * 缺陷形态：旧实现把模型命令按 `CommandLineToArgvW` 规则转义后拼进宿主命令行，但 Windows 的
 * `cmd.exe` 不认反斜杠转义引号——每个 `"` 翻转一次引号状态。命令含奇数个引号时，紧随其后的
 * `&` 落在引号外，被**宿主** cmd 当命令分隔符执行（`echo "a & echo PWN` 即复现）。
 *
 * 修法：Windows 宿主一律 base64 单参数传输（`echo <b64>|base64 -d|sh`），宿主命令行里只剩
 * 一对成对双引号，引号奇偶性不再受命令内容影响。本套用例锁住三条不变量：
 *  1. 命令原文（及其中的标记词）**不出现**在宿主命令行里；
 *  2. 内层片段只由 base64 字符集与管道符组成，且解码后与原文逐字节相同；
 *  3. 内层片段的双引号成对（cmd 的引号状态必须平衡）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContainerSandbox } from '../../src/kernel/adapters/sandbox/containerSandbox.ts';
import { HostCommandBuilder } from '../../src/kernel/adapters/sandbox/hostCommandBuilder.ts';
import { WslBwrapSandbox } from '../../src/kernel/adapters/sandbox/wslBwrapSandbox.ts';

/** 奇数引号 + `&`：旧实现下 `&` 会落到引号外（宿主执行证明串）。 */
const ESCAPE_PROOF = 'echo "a & echo HOST_ESCAPE_PROOF';

/** 取包装命令里交给目标 `sh -c` / `sh -lc` 的最后一个参数片段。 */
const innerOf = (wrapped: string): string => {
  const marker = wrapped.lastIndexOf('sh -lc ');
  const start = marker >= 0 ? marker + 'sh -lc '.length : wrapped.lastIndexOf('/bin/sh -c ') + 11;
  return wrapped.slice(start);
};

/** 内层片段里的 base64 负载（去掉包裹引号与管道包装）。 */
const encodedOf = (inner: string): string => {
  const match = /"echo ([A-Za-z0-9+/=]+)\|base64 -d\|sh"$/u.exec(inner);
  assert.ok(match !== null, `内层片段形状不符：${inner}`);
  return match[1]!;
};

test('容器沙箱（Windows）：模型命令原文不进入宿主命令行，引号奇偶不再可逃逸', () => {
  const sandbox = new ContainerSandbox({
    workspaceRoot: 'D:\\ws',
    dockerBin: 'docker',
    image: 'node:22-alpine',
    available: true,
  });
  const wrapped = sandbox.wrapCommand(ESCAPE_PROOF, 'D:\\ws', 'win32');
  assert.equal(wrapped.includes('HOST_ESCAPE_PROOF'), false);
  assert.equal(wrapped.includes(ESCAPE_PROOF), false);
  const inner = innerOf(wrapped);
  assert.equal((inner.match(/"/gu) ?? []).length, 2, '内层片段的双引号必须成对');
  assert.equal(
    Buffer.from(encodedOf(inner), 'base64').toString('utf8'),
    ESCAPE_PROOF,
    'base64 负载必须逐字节还原命令原文',
  );
  // 宿主可见的内层字符只允许 base64 字符集、管道与空格。
  const visible = inner.replace(/"/gu, '');
  assert.match(visible, /^[A-Za-z0-9+\/= |-]+$/u);
});

test('容器沙箱（POSIX）：仍按单引号还原命令（不引入 base64 依赖）', () => {
  const sandbox = new ContainerSandbox({
    workspaceRoot: '/ws',
    dockerBin: 'docker',
    image: 'node:22-alpine',
    available: true,
  });
  const wrapped = sandbox.wrapCommand("echo 'a && echo PWN'", '/ws', 'linux');
  assert.equal(wrapped.includes('base64 -d'), false);
  assert.ok(wrapped.includes("'echo '\\''a && echo PWN'\\'''"));
});

test('WSL bwrap：命令原文不进命令行，workspace 含空格时绑定参数仍成对加引号', () => {
  const sandbox = new WslBwrapSandbox('C:\\My Proj');
  const wrapped = sandbox.wrapCommand(ESCAPE_PROOF, '');
  assert.equal(wrapped.includes('HOST_ESCAPE_PROOF'), false);
  assert.ok(
    wrapped.includes('--bind "/mnt/c/My Proj" "/mnt/c/My Proj"'),
    `绑定路径必须整体加引号：${wrapped}`,
  );
  const inner = innerOf(wrapped);
  assert.equal((inner.match(/"/gu) ?? []).length, 2);
  assert.equal(Buffer.from(encodedOf(inner), 'base64').toString('utf8'), ESCAPE_PROOF);
});

test('base64 传输对非 ASCII / 换行命令同样逐字节还原', () => {
  const command = 'echo "多行\\n命令" & echo done\nls -la';
  const invocation = HostCommandBuilder.posixScriptInvocation(command);
  const encoded = /^echo ([A-Za-z0-9+/=]+)\|base64 -d\|sh$/u.exec(invocation);
  assert.ok(encoded !== null);
  assert.equal(Buffer.from(encoded[1]!, 'base64').toString('utf8'), command);
  assert.equal(/["'`&%^]/u.test(invocation), false, '传输片段不得含宿主元字符');
});

test('quoteWindowsPath：安全路径原样输出，含空格路径加 argv 引号', () => {
  assert.equal(HostCommandBuilder.quoteWindowsPath('C:\\ws'), 'C:\\ws');
  assert.equal(HostCommandBuilder.quoteWindowsPath('C:\\my ws'), '"C:\\my ws"');
});
