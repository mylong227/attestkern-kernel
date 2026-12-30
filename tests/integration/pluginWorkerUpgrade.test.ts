import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'vitest';
import { PluginBundler } from '../../src/kernel/plugin/pluginBundler.ts';
import { PluginWorkerSupervisor } from '../../src/kernel/plugin/worker/pluginWorkerSupervisor.ts';
import { PluginWorkerCounters } from '../../src/kernel/plugin/worker/pluginWorkerCounters.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

test('R45 同名受管版本及正在切换的插件均不可被离线包覆盖', async () => {
  const fixture = new PluginUpgradeFixture();
  try {
    fixture.write();
    await fixture.registry.install('demo');
    fixture.write({ version: '2' });
    const keyFile = join(fixture.root, 'key');
    const workspaceDir = fixture.workspaceRoot;
    const { path: zipPath } = await PluginBundler.packBundle({
      registry: fixture.registry, workspaceDir, pluginsDir: fixture.pluginsDir, keyFile,
      profile: { name: 'protected', plugins: ['demo'] },
    });
    const unpack = () => PluginBundler.unpackBundle({ zipPath, keyFile, workspaceDir,
      pluginsDir: fixture.pluginsDir, home: fixture.home });
    const lock = await fixture.store.lease('demo', 'write');
    try {
      await assert.rejects(unpack(), /切换/u);
    } finally {
      lock.release();
    }
    await assert.rejects(unpack(), /upgrade/u);
    const current = fixture.store.current('demo');
    assert.ok(current);
    fixture.store.verified('demo', current);
    assert.match(await readFile(join(fixture.pluginsDir, 'demo', 'index.js'), 'utf8'), /version: '1'/u);
  } finally {
    await fixture.dispose();
  }
});

test.each([
  ['wrong', '2', [], true, '导出'],
  ['demo', '1', [], true, '导出'],
  ['demo', '2', ['fs.read'], true, '导出'],
  ['demo', '2', [], false, '健康'],
  ['demo', '2', [], true, ''],
] as const)('R45 真子进程激活核对 name=%s version=%s permissions=%j healthy=%s', async (name, version, permissions, healthy, reason) => {
  const fixture = new PluginUpgradeFixture();
  const entryPath = join(fixture.root, 'worker.mjs');
  const supervisor = new PluginWorkerSupervisor({
    pluginName: 'demo', pluginVersion: '2', approvedPermissions: [], entryPath,
  }, new PluginWorkerCounters());
  try {
    const meta = JSON.stringify({ name, version, permissions });
    await writeFile(entryPath, `export default { meta:${meta}, activate(){}, async healthCheck(){return ${healthy}} };`);
    const launch = supervisor.start(() => undefined);
    if (reason) {
      await assert.rejects(launch, new RegExp(reason, 'u'));
      assert.equal(supervisor.state, 'failed');
    } else {
      await launch;
      assert.equal(supervisor.state, 'ready');
    }
  } finally {
    await supervisor.stop();
    await fixture.dispose();
  }
});
