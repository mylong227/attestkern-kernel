/** 内部适配器的实例隔离。对外契约仅通过公开入口验证。 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test } from 'vitest';
import { WorkspaceTrustResolver } from '../../src/kernel/config/workspaceTrustResolver.ts';
import { ChildProcessEnvironment } from '../../src/kernel/config/childProcessEnvironment.ts';
import { EgressPolicy } from '../../src/kernel/security/egressPolicy.ts';
import { SsrfGuard } from '../../src/kernel/security/ssrfGuard.ts';
import { WorktreeOps } from '../../src/kernel/subagent/worktreeOps.ts';
import { KeyedReadWriteLock } from '../../src/foundation/concurrency/keyedReadWriteLock.ts';
import { AttestCliLocator } from '../../src/kernel/security/attestCliLocator.ts';

test('同一路径的信任决策按读取内容和授权记录隔离，授权写入失败保持受限', () => {
  const resolveWith = (url: string, trusted: boolean) => new WorkspaceTrustResolver(
    { read: () => Buffer.from(JSON.stringify({ baseUrl: url })), exists: () => true, list: () => [] },
    (home) => ({
      check: () => ({ trusted: trusted && home === 'first', warnings: [] }),
      grant: () => ({ ok: false, warnings: ['read only'] }),
      normalize: (workspace: string) => workspace,
    }),
    (config) => config,
  );
  const options = { workspace: '.', userHomedir: 'first', projectPath: 'settings.json', grant: false };
  const first = resolveWith('https://one.example', true);
  const second = resolveWith('https://two.example', false);
  const trusted = first.resolve(options, () => []);
  const restricted = second.resolve({ ...options, grant: true }, (_source, layer) => {
    assert.equal(layer['baseUrl'], 'https://two.example');
    return [];
  });
  assert.equal(trusted.mode, 'trusted');
  assert.notEqual(trusted.configHash, restricted.configHash);
  assert.equal(restricted.mode, 'restricted');
  assert.equal(restricted.granted, false);
  assert.deepEqual(restricted.warnings, ['read only']);
  assert.equal(first.resolve({ ...options, userHomedir: 'second' }, () => []).mode, 'restricted');
  assert.deepEqual(first.resolve(options, () => []), trusted);
});

test('两个出站策略并行解析同一主机，混入一个私网地址就拒绝该次请求', async () => {
  const policy = (addresses: readonly string[]) =>
    new EgressPolicy(new SsrfGuard(), async () => addresses, () => ({}));
  const url = 'https://example.org/';
  const [allowed, refused] = await Promise.all([
    policy(['8.8.8.8']).resolve(url),
    policy(['8.8.8.8', '127.0.0.1']).resolve(url),
  ]);
  assert.deepEqual(allowed, { blocked: false, addresses: ['8.8.8.8'] });
  assert.equal(refused.blocked, true);
});

test('工作树回退复制失败会移除临时目录并释放仓库锁，其他仓库可并行进入', async () => {
  const locks = new KeyedReadWriteLock();
  const removed: string[] = [];
  const ops = new WorktreeOps(locks, async () => Promise.reject(new Error('git unavailable')), {
    createCopyDirectory: () => 'copy-temp',
    copy: () => assert.fail('copy failed'),
    remove: async (path) => { removed.push(String(path)); },
    mkdir: mkdirSync,
    write: writeFileSync,
  });
  await assert.rejects(ops.createWorktree('repo', 'agent'), /copy failed/u);
  assert.deepEqual(removed, ['copy-temp']);
  assert.equal(locks.stats().keys, 0);
  await ops.withWorktreeLock('repo', async () => {
    await ops.withWorktreeLock('other', async () => {
      assert.equal(locks.stats().writers, 2);
    });
  });
  assert.equal(locks.stats().keys, 0);
});

test('定位启动器按实例的平台选择文件名，一次定位只取一次环境', () => {
  for (const platform of ['linux', 'win32'] as const) {
    let reads = 0;
    const locator = new AttestCliLocator(
      (file) => file.endsWith('package.json') || file.startsWith('bin'),
      () => { reads += 1; return { PATH: 'bin' }; },
      { platform, arch: 'x64' },
    );
    const expected = platform === 'win32' ? 'attestkern-cli.exe' : 'attestkern-cli';
    assert.ok(locator.locate().endsWith(expected));
    assert.equal(reads, 1);
  }
});

test('子进程只继承本次快照允许的键，非法白名单不能生效', () => {
  const filter = new ChildProcessEnvironment(['PATH']);
  assert.deepEqual(filter.project({ Path: 'one', SECRET: 'x' }), { Path: 'one' });
  assert.deepEqual(filter.project({ PATH: 'two' }), { PATH: 'two' });
  assert.throws(() => new ChildProcessEnvironment(['PATH', null]), /白名单/u);
});
