import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import type { SandboxPort } from '../../src/index.ts';
import { ShellTestCommandRunner } from '../../src/kernel/adapters/tool/verify/shellTestCommandRunner.ts';
import { IsolationGuard } from '../../src/kernel/adapters/sandbox/isolationGuard.ts';
import { minimumIsolation, isolationProof as proof } from '../fixtures/isolationProof.ts';

test('授权目录被移走且被同名目录替换后，旧证据不能继续包装命令', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'isolation-replace-'));
  const root = join(parent, 'root');
  try {
    const port: SandboxPort = {
      name: 'controlled', check: async () => ({ allowed: true }), isolationEvidence: () => ({ ...proof, workspaceRoot: root }),
      wrapCommand: command => command, wrapArgv: () => ({ bin: 'node', args: [] }),
    };
    const bind = () => new IsolationGuard(port, minimumIsolation, { root, platform: process.platform, now: () => 1 });
    const absent = bind();
    await mkdir(root);
    assert.equal(absent.inspect().satisfied, false);
    const guard = bind();
    assert.equal(guard.inspect().satisfied, true);
    const nested = join(root, 'plugins', 'demo');
    await mkdir(nested, { recursive: true });
    assert.doesNotThrow(() => guard.assertDispatch(nested));
    assert.throws(() => guard.assertDispatch(parent), { code: 'PERMISSION_DENIED' });
    assert.throws(() => guard.assertDispatch(join(root, 'missing')), { code: 'PERMISSION_DENIED' });
    await rename(root, join(parent, 'former'));
    assert.equal(guard.inspect().satisfied, false);
    await mkdir(root);
    assert.equal(guard.inspect().satisfied, false);
    assert.equal((await guard.check({ kind: 'command', target: 'sample' })).allowed, false);
    assert.throws(() => guard.wrapCommand('sample', root), { code: 'PERMISSION_DENIED' });
    assert.throws(() => guard.wrapArgv?.([], root), { code: 'PERMISSION_DENIED' });
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('授权和包装之间过期，子工作区沿用父证据，argv 及命令均不能派发', async () => {
  let now = 1;
  const root = tmpdir();
  let released = 0;
  const port: SandboxPort = {
    name: 'controlled', check: async () => ({ allowed: true }),
    isolationEvidence: () => ({ ...proof, workspaceRoot: root, expiresAtMs: 2 }),
    wrapCommand: command => command, wrapArgv: () => ({ bin: 'node', args: [] }),
    releaseWrappedCommand: () => { released++; }, rescope: () => port,
  };
  const guard = new IsolationGuard(port, minimumIsolation, { root, platform: process.platform, now: () => now });
  assert.equal(guard.wrapArgv?.([], root).bin, 'node');
  const child = join(root, 'child');
  assert.throws(() => guard.rescope(child).wrapCommand?.('x', child), { code: 'PERMISSION_DENIED' });
  assert.throws(() => guard.wrapCommand('x', child), { code: 'PERMISSION_DENIED' });
  now = 2;
  assert.throws(() => guard.wrapArgv?.([], root), { code: 'PERMISSION_DENIED' });
  guard.releaseWrappedCommand('x', root);
  assert.equal(released, 1);
  assert.equal((await guard.check({ kind: 'file_read', target: 'x' })).allowed, true);
});

test('包装或准备报告时隔离证明过期，拒绝派发且释放封装', async () => {
  const root = await mkdtemp(join(tmpdir(), 'proof-expired-'));
  try {
    for (const stage of ['wrap', 'report']) {
      let now = 1;
      let released = 0;
      const guard = new IsolationGuard({
        name: 'controlled', check: async () => ({ allowed: true }),
        isolationEvidence: () => ({ ...proof, workspaceRoot: root, expiresAtMs: 2 }),
        wrapCommand: command => { if (stage === 'wrap') now = 2; return command; },
        releaseWrappedCommand: () => { released++; },
      }, minimumIsolation, { root, platform: process.platform, now: () => now });
      const runner = new ShellTestCommandRunner(guard, { gate: async () => undefined }, {
        reporter: { begin: () => {
          now = 2;
          return { read: () => assert.fail('不能读取未派发的命令结果'), close: () => undefined };
        } },
      });
      await assert.rejects(runner.run('invalid-inert', root, 500, 512, 's'), { code: 'PERMISSION_DENIED' });
      assert.equal(released, 1);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
