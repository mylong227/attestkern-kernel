/**
 * Windows 原生沙箱命令文件：路径随机化 + 独占创建（不跟随预放置的同名文件/链接）。
 *
 * 回归：固定名 `cmd-<hash>.txt` 落在模型可写目录，命令文件可被预置/替换；
 * 现在每次调用生成不可预测的文件名并以 `wx` 独占创建。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { WindowsNativeSandbox } from '../../src/kernel/adapters/sandbox/windowsNativeSandbox.ts';

const sandboxOf = (root: string): WindowsNativeSandbox =>
  new WindowsNativeSandbox(root, { platform: 'win32', locateCli: () => 'attestkern-cli' });

const scriptPathOf = (wrapped: string): string => {
  const match = /--command-file "([^"]+)"/u.exec(wrapped);
  assert.ok(match?.[1] !== undefined, `包装命令必须带 --command-file：${wrapped}`);
  return match[1].replaceAll('""', '"');
};

test('同一命令两次包装生成不同命令文件（名字不可预测）', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-win-sandbox-'));
  try {
    const sandbox = sandboxOf(root);
    const firstWrapped = sandbox.wrapCommand('echo hi', root);
    const first = scriptPathOf(firstWrapped);
    const second = scriptPathOf(sandbox.wrapCommand('echo hi', root));
    assert.notEqual(first, second);
    assert.equal(readFileSync(first, 'utf8'), 'echo hi');
    const sha = /--command-sha256 "([0-9a-f]{64})"/u.exec(firstWrapped);
    assert.equal(sha?.[1], createHash('sha256').update('echo hi').digest('hex'), '必须带命令文件摘要');
    assert.equal(readFileSync(second, 'utf8'), 'echo hi');
    sandbox.releaseWrappedCommand('missing', root);
    assert.equal(existsSync(first), true);
    sandbox.dispose();
    sandbox.dispose();
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
