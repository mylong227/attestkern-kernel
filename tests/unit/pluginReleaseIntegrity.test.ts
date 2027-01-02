import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';
import { PluginArtifacts } from '../../src/kernel/plugin/pluginArtifacts.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

test('R45 首装阶段中断，已提交代次只收尾，未提交代次撤销新信任及目录', async () => {
  const fixture = new PluginUpgradeFixture();
  const { store } = fixture;
  try {
    fixture.write();
    await fixture.registry.install('demo');
    const records = join(dirname(store.trust.path), 'plugin-releases', store.scope, 'demo');
    const current = join(records, 'current.json');
    const intent = join(records, 'install.json');
    const manifest = readFileSync(join(store.directory('demo'), PluginArtifacts.MANIFEST), 'utf8');
    const release = store.current('demo');
    assert.ok(release);
    copyFileSync(current, intent);
    await assert.rejects(fixture.registry.install('demo'), /待恢复/u);
    await store.reconcile();
    assert.deepEqual(store.pending(), []);
    assert.equal(store.current('demo')?.id, release.id);
    assert.equal(store.trust.decide('demo', manifest).releaseId, release.id);

    copyFileSync(current, intent);
    store.forget('demo');
    await store.reconcile();
    assert.equal(existsSync(store.directory('demo')), false);
    assert.equal(store.trust.decide('demo', manifest).trusted, false);
    assert.deepEqual(store.pending(), []);
    await store.reconcile();
    assert.equal(store.current('demo'), undefined);
  } finally {
    await fixture.dispose();
  }
});

test('R45 等待运行锁时批准记录消失，不降为旧版插件启动', async () => {
  const fixture = new PluginUpgradeFixture();
  const { store } = fixture;
  try {
    fixture.write();
    await fixture.registry.install('demo');
    const writer = await store.lease('demo', 'write');
    try {
      const loading = fixture.loader.load(fixture.manager, fixture.pluginsDir, {
        workspaceRoot: fixture.workspaceRoot, trustHome: fixture.home, writer,
      });
      store.forget('demo');
      assert.ok(store.trust.revoke('demo'));
      await assert.rejects(loading, { code: 'CONFLICT' });
      assert.deepEqual(fixture.imports, []);
      assert.deepEqual(fixture.workers, []);
      assert.deepEqual(fixture.manager.names(), []);
      (await store.lease('demo', 'runtime')).release();
    } finally {
      writer.release();
    }
  } finally {
    await fixture.dispose();
  }
});

test('R45 信任存储正忙或损坏时拒绝移除，原记录恢复后可正常卸载', async () => {
  const fixture = new PluginUpgradeFixture();
  try {
    fixture.write();
    await fixture.registry.install('demo');
    const { path } = fixture.store.trust;
    const snapshot = readFileSync(path);
    const lock = new FileLock(path);
    assert.equal(lock.tryAcquire(), true);
    try {
      const failed = fixture.store.trust.record('demo', 'remote', 'unapproved');
      assert.equal(failed.ok, false);
      assert.match(failed.warnings.join(' '), /等待超时/u);
      await assert.rejects(fixture.registry.remove('demo'), /撤销失败/u);
      assert.deepEqual(readFileSync(path), snapshot);
    } finally {
      lock.release();
    }
    writeFileSync(path, '{');
    await assert.rejects(fixture.registry.remove('demo'), /记录损坏/u);
    assert.ok(fixture.store.current('demo'));
    assert.equal(existsSync(fixture.store.directory('demo')), true);
    writeFileSync(path, snapshot);
    await fixture.registry.remove('demo');
    assert.equal(existsSync(fixture.store.directory('demo')), false);
    assert.equal(fixture.store.current('demo'), undefined);
  } finally {
    await fixture.dispose();
  }
});

test('R45 零字节条目也计入制品边界，超过 4096 项拒绝预览', async () => {
  const fixture = new PluginUpgradeFixture();
  try {
    await fixture.start();
    fixture.write({ version: '2' });
    const folder = join(fixture.source, 'demo', 'files');
    mkdirSync(folder);
    for (let i = 0; i < 4094; i++) writeFileSync(join(folder, String(i)), '');
    await assert.rejects(fixture.preview(), /上限|超限/u);
    // 原目录恰好 4096 项。补入 package.json 后，落盘制品有 4097 项。
    unlinkSync(join(folder, '4093'));
    await assert.rejects(fixture.preview(), /上限|超限/u);
    unlinkSync(join(folder, '4092'));
    assert.equal((await fixture.preview()).candidate.version, '2');
    assert.deepEqual(fixture.store.pending(), []);
    assert.equal(fixture.manager.isStarted('demo'), true);
    assert.equal(fixture.imports.length, 1);
  } finally {
    await fixture.dispose();
  }
// 4094 次同步写盘 + 清理在全量并行 coverage 下会触及 vitest 默认 30s 等待上限；只放宽等待，判据不变。
}, 60_000);
