import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { PluginLoader } from '../../src/kernel/plugin/pluginLoader.ts';
import { InstalledPluginLoader } from '../../src/kernel/plugin/installedPluginLoader.ts';
import { PluginManager } from '../../src/kernel/plugin/pluginManager.ts';
import type { PluginWorkerCounters } from '../../src/kernel/plugin/worker/pluginWorkerCounters.ts';
import { PluginWorkerMetrics } from '../../src/kernel/plugin/worker/pluginWorkerMetrics.ts';
import { pluginFiles } from '../../src/kernel/plugin/pluginFiles.ts';
import { Container } from '../../src/kernel/composition/container.ts';

test('两个装载器可并行使用相反的远程策略，放行也只创建 Worker', async () => {
  const workers: string[] = [];
  const files = {
    entries: () => ['demo'],
    exists: () => true,
    readManifestText: () => '{"name":"demo","source":"remote"}',
    parseManifest: pluginFiles.parseManifest,
  };
  const host = {
    trustStore: () => undefined,
    importPlugin: async () => assert.fail('远程插件不得在宿主中执行'),
    createWorker: ({ name }: { name: string }) => {
      workers.push(name);
      return { meta: { name }, apply: () => undefined };
    },
  };
  const deny = new InstalledPluginLoader(false, files, host);
  const allow = new InstalledPluginLoader(true, files, host);
  const blocked = new PluginManager(new Container());
  const enabled = new PluginManager(new Container());
  try {
    const [, loaded] = await Promise.all([
      assert.rejects(deny.load(blocked, 'plugins'), /远程插件默认不加载/u),
      allow.load(enabled, 'plugins'),
    ]);
    assert.deepEqual(loaded, ['demo']);
    assert.deepEqual(blocked.names(), []);
    assert.deepEqual(workers, ['demo']);
  } finally {
    await Promise.all([blocked.disposeAll(), enabled.disposeAll()]);
  }
});

test('两个宿主并行加载同名插件，各计一次，进程诊断汇总两次', async () => {
  const name = 'loader-metrics';
  const before = PluginWorkerMetrics.snapshot(name).activations;
  const counters: PluginWorkerCounters[] = [];
  const files = {
    entries: () => [name],
    exists: () => true,
    readManifestText: () => JSON.stringify({ name, source: 'remote' }),
    parseManifest: pluginFiles.parseManifest,
  };
  const host = {
    trustStore: () => undefined,
    importPlugin: async () => assert.fail('不在宿主执行'),
    createWorker: (_options: unknown, metrics: PluginWorkerCounters) => {
      counters.push(metrics);
      return { meta: { name }, apply: () => metrics.record(name, 'activation') };
    },
  };
  const managers = [new PluginManager(new Container()), new PluginManager(new Container())];
  try {
    await Promise.all(managers.map(manager => new InstalledPluginLoader(true, files, host).load(manager, 'plugins')));
    assert.deepEqual(counters.map(metrics => metrics.snapshot(name).activations), [1, 1]);
    assert.equal(PluginWorkerMetrics.snapshot(name).activations, before + 2);
  } finally {
    await Promise.all(managers.map(manager => manager.disposeAll()));
  }
});

test('目录缺失才触发回调，目录后来创建时复用原装载器', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loader-'));
  const loader = new InstalledPluginLoader(false);
  const manager = new PluginManager(new Container());
  const path = join(dir, 'new');
  let missing = 0;
  const onMissing = (): void => { missing += 1; };
  try {
    assert.deepEqual(await loader.load(manager, path, { onMissing }), []);
    mkdirSync(path);
    assert.deepEqual(await loader.load(manager, path, { onMissing }), []);
    assert.equal(missing, 1);
  } finally {
    await manager.disposeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('PluginLoader.readManifest 容错（P1-2 恢复覆盖）', () => {
  test('坏 JSON ⇒ 空对象（按「无清单」处理，不抛错）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loader-'));
    try {
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, '{not-json', 'utf8');
      assert.deepEqual(PluginLoader.readManifest(bad), {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('非对象 JSON（数组/标量）⇒ 空对象，不穿透成 manifest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loader-'));
    try {
      const array = join(dir, 'array.json');
      writeFileSync(array, '[1,2,3]', 'utf8');
      assert.deepEqual(PluginLoader.readManifest(array), {});
      const scalar = join(dir, 'scalar.json');
      writeFileSync(scalar, '"just-a-string"', 'utf8');
      assert.deepEqual(PluginLoader.readManifest(scalar), {});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('合法对象清单 ⇒ 原样返回', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loader-'));
    try {
      const good = join(dir, 'ok.json');
      writeFileSync(good, '{"name":"p","entry":"index.js"}', 'utf8');
      assert.deepEqual(PluginLoader.readManifest(good), { name: 'p', entry: 'index.js' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
