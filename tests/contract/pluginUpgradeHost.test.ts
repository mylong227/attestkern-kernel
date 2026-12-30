import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { AttestKernel, MemoryStorage, MockModel } from '../../src/index.ts';
import { PluginUpgradeFixture } from '../fixtures/pluginUpgradeFixture.ts';

test('R45 公开宿主经本地源预览、批准、切换与重新启动，仅提供已批准版本的工具', async () => {
  const fixture = new PluginUpgradeFixture();
  vi.stubEnv('ATTESTKERN_HOME', join(fixture.home, '.attestkern'));
  vi.stubEnv('ATTESTKERN_REGISTRY_URL', '');
  const source = { localDir: fixture.source };
  const start = () => AttestKernel.create({
    workspaceRoot: fixture.workspaceRoot, model: new MockModel(), storage: new MemoryStorage(),
    workbench: false, receipts: false, telemetry: false,
    config: { plugin: { enabled: true, only: ['demo'], permissions: ['rpc.register'] } },
  });
  const active = (kernel: AttestKernel) => kernel.runtime.tools.list()
    .filter(tool => tool.name === 'demo_tool').map(tool => tool.description);
  let kernel: AttestKernel | undefined;
  try {
    fixture.write({ dataVersion: 'v1' });
    await fixture.registry.install('demo');
    kernel = await start();
    const handle = kernel.config.pluginStack;
    assert.ok(handle?.previewUpgrade && handle.upgrade && handle.applyProfile);
    assert.deepEqual(handle.names(), ['demo']);
    assert.deepEqual(active(kernel), ['1']);
    fixture.write({
      version: '2', dataVersion: 'v2', permissions: ['rpc.register'],
      migration: { from: 'v1', rename: { old: 'new' } },
      contributions: { tools: ['demo_tool'], rpc: ['demo.read'] },
    });
    // 不得拿已装目录冒充可信更新源，索引中的本地路径同样保留远端隔离语义。
    await assert.rejects(handle.previewUpgrade('demo'), /未找到插件/u);
    const catalog = join(fixture.root, 'catalog.json');
    await writeFile(catalog, JSON.stringify({ plugins: [
      { name: 'demo', version: '2', localPath: join(fixture.source, 'demo') },
    ] }));
    const remote = await handle.previewUpgrade('demo', catalog);
    assert.equal(remote.runtime.backend, 'worker');
    assert.equal(remote.candidate.source, 'remote');
    const preview = await handle.previewUpgrade('demo', source);
    assert.notEqual(preview.digest, remote.digest);
    assert.equal(preview.current.version, '1');
    assert.equal(preview.candidate.version, '2');
    assert.deepEqual(preview.permissions.added, ['rpc.register']);
    assert.equal(preview.runtime.backend, 'host');
    const approval = fixture.approve(preview);
    await assert.rejects(handle.previewUpgrade('outside'), /plugin\.only/u);
    await assert.rejects(handle.upgrade('outside', approval), /plugin\.only/u);
    await assert.rejects(handle.applyProfile({ name: 'denied', plugins: ['demo', 'outside'] }), /plugin\.only/u);
    await assert.rejects(handle.upgrade('demo', { ...approval, approvedPermissions: [] }, source));
    assert.deepEqual(active(kernel), ['1']);
    const installed = await handle.upgrade('demo', approval, source);
    assert.equal(installed.digest, preview.digest);
    assert.deepEqual(active(kernel), ['2']);
    await handle.applyProfile({ name: 'coding', plugins: ['demo'] }, source);
    assert.deepEqual(handle.names(), ['demo']);
    const applying = handle.applyProfile({ name: 'stop', plugins: ['demo'] }, source);
    await assert.rejects(handle.uninstall('demo'), /变更/u);
    await Promise.all([kernel.close(), applying]);
    await assert.rejects(handle.loadInstalled(), /关闭/u);
    assert.deepEqual(handle.names(), []);
    assert.deepEqual(active(kernel), []);
    kernel = await start();
    assert.deepEqual(active(kernel), ['2']);
    const reopened = kernel.config.pluginStack;
    assert.ok(reopened);
    assert.deepEqual(reopened.names(), ['demo']);
    // create 已经执行过 loadInstalled。再次调用只返回新装载的增量。
    assert.deepEqual(await reopened.loadInstalled(), []);
    assert.deepEqual(reopened.names(), ['demo']);
    assert.deepEqual(active(kernel), ['2']);
    assert.equal(await readFile(join(fixture.data, 'new.json'), 'utf8'), '{"visits":3}');
    await assert.rejects(readFile(join(fixture.data, 'old.json')), { code: 'ENOENT' });
  } finally {
    await kernel?.close();
    vi.unstubAllEnvs();
    await fixture.dispose();
  }
});

test('R45 宿主停机超时后只允许重试清理，不重新开放管理入口', async () => {
  const fixture = new PluginUpgradeFixture();
  vi.stubEnv('ATTESTKERN_HOME', join(fixture.home, '.attestkern'));
  let kernel: AttestKernel | undefined;
  try {
    fixture.write({}, 'effect() { return new Promise(resolve => setTimeout(resolve, 3000)); }');
    await fixture.registry.install('demo');
    kernel = await AttestKernel.create({
      workspaceRoot: fixture.workspaceRoot, model: new MockModel(), storage: new MemoryStorage(),
      workbench: false, receipts: false, telemetry: false, config: { plugin: { enabled: true } },
    });
    const stack = kernel.config.pluginStack;
    assert.ok(stack);
    assert.deepEqual(stack.names(), ['demo']);
    vi.useFakeTimers();
    const closing = assert.rejects(stack.disposeAll(), /超时/u);
    await vi.advanceTimersByTimeAsync(2001);
    await closing;
    assert.deepEqual(stack.names(), ['demo']);
    assert.equal(kernel.runtime.tools.list().some(item => item.name === 'demo_tool'), false);
    await assert.rejects(stack.loadInstalled(), /关闭/u);
    await vi.advanceTimersByTimeAsync(1000);
    await stack.disposeAll();
    assert.deepEqual(stack.names(), []);
    await assert.rejects(stack.loadInstalled(), /关闭/u);
  } finally {
    vi.useRealTimers();
    await kernel?.close();
    vi.unstubAllEnvs();
    await fixture.dispose();
  }
});
