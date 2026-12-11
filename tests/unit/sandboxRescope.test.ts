/**
 * 沙箱按子根重建（2026-12-05 CR P1）：子代理 / 隔离工作流的根与父工作区不同，
 * 沿用父沙箱会让路径裁决与实际工作目录不一致。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { PolicySandbox } from '../../src/kernel/adapters/sandbox/policySandbox.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

test('PolicySandbox.rescope：绑定新根后按新根裁决（父目录写被拒、子根写放行）', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-rescope-'));
  dirs.push(parent);
  const childRoot = join(parent, 'child');
  const sandbox = new PolicySandbox({ workspaceRoot: parent });
  const scoped = sandbox.rescope(childRoot);
  assert.equal(scoped.name, 'policy');
  assert.notEqual(scoped, sandbox);

  const parentWrite = await scoped.check({ kind: 'file_write', target: join(parent, 'outside.txt') });
  assert.equal(parentWrite.allowed, false, '子沙箱不得写父工作区');
  const childWrite = await scoped.check({ kind: 'file_write', target: join(childRoot, 'ok.txt') });
  assert.equal(childWrite.allowed, true, '子沙箱必须能写自己的工作区');
});

test('WindowsNativeSandbox.rescope 不改变 profile 名（策略同源）', async () => {
  const { WindowsNativeSandbox } = await import('../../src/kernel/adapters/sandbox/windowsNativeSandbox.ts');
  const parent = mkdtempSync(join(tmpdir(), 'attestkern-sandbox-rescope-'));
  dirs.push(parent);
  const sandbox = new WindowsNativeSandbox(parent, {
    platform: 'win32',
    locateCli: () => 'attestkern-cli',
  });
  const scoped = sandbox.rescope(join(parent, 'child'));
  assert.equal(scoped.name, 'windows-native');
});
