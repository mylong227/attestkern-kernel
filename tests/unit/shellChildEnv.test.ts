/**
 * shell 子进程环境：只继承白名单系统变量，宿主密钥不进子进程。
 *
 * 回归背景：`ShellChildEnv.clean()` 曾返回整份 `process.env` 副本，`shell{command:"env"}`
 * 可把 API key / token 打进工具输出 → spill → 事件 → 模型上下文。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ShellChildEnv } from '../../src/kernel/adapters/tool/shell/shellChildEnv.ts';

test('只保留白名单系统变量（PATH/TEMP 等）', () => {
  const env = KernelEnv.withSnapshot(
    { PATH: '/usr/bin', TEMP: '/tmp', LANG: 'C.UTF-8' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(env['PATH'], '/usr/bin');
  assert.equal(env['TEMP'], '/tmp');
  assert.equal(env['LANG'], 'C.UTF-8');
});

test('宿主密钥不进入子进程环境', () => {
  const env = KernelEnv.withSnapshot(
    { PATH: '/usr/bin', DEEPSEEK_API_KEY: 'sk-secret', ATTESTKERN_SERVE_TOKEN: 'token-secret' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(env['DEEPSEEK_API_KEY'], undefined);
  assert.equal(env['ATTESTKERN_SERVE_TOKEN'], undefined);
});

test('NODE_OPTIONS 里的代理 shim 被剔除，其余开关保留', () => {
  const shim = KernelEnv.withSnapshot(
    { NODE_OPTIONS: '--require /x/node-language-shim.cjs --max-old-space-size=512' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(shim['NODE_OPTIONS'], '--max-old-space-size=512');
});

test('NODE_OPTIONS 中含空格的引号路径按整段剔除，不留下残缺参数', () => {
  for (const options of [
    '--require="D:/Program Files/WorkBuddy/node-language-shim.cjs" --max-old-space-size=512',
    '--require "D:/Program Files/WorkBuddy/node-safe-delete-shim.cjs"',
    '--import="C:/Program Files/Host/node-brokered-fs.mjs" --enable-source-maps',
  ]) {
    const env = KernelEnv.withSnapshot({ NODE_OPTIONS: options }, () => ShellChildEnv.clean());
    assert.equal(env['NODE_OPTIONS'], options.includes('--max-old-space-size') ? '--max-old-space-size=512'
      : options.includes('--enable-source-maps') ? '--enable-source-maps' : '');
  }
  const kept = KernelEnv.withSnapshot(
    { NODE_OPTIONS: '--require="D:/Program Files/Host/telemetry.cjs" --max-old-space-size=512' },
    () => ShellChildEnv.clean(),
  );
  assert.equal(kept['NODE_OPTIONS'], '--require="D:/Program Files/Host/telemetry.cjs" --max-old-space-size=512');
});
