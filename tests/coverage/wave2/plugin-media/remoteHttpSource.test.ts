/**
 * Wave2 / plugin：`RemoteHttpSource` 的索引解析与离线降级。
 *
 * 判据口径：注入假 fetcher（不联网）；覆盖条目过滤、downloadUrl 回落、查询过滤、失败降级。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { PluginManifest } from '../../../../src/kernel/plugin/manifest.ts';
import { RemoteHttpSource } from '../../../../src/kernel/plugin/remoteHttpSource.ts';

const manifestOf = (overrides: Partial<PluginManifest> = {}): PluginManifest =>
  ({ name: 'alpha', version: '1.0.0', ...overrides }) as PluginManifest;

test('search：解析索引、跳过无名/无版本条目、downloadUrl 缺失回落索引地址', async () => {
  const source = new RemoteHttpSource('https://registry.example/index.json', async () => ({
    plugins: [
      { ...manifestOf(), downloadUrl: 'https://cdn.example/alpha.zip' },
      manifestOf({ name: 'beta' }),
      { description: '缺 name/version' },
      null,
      'not-an-object',
    ],
  }));
  const all = await source.search();
  assert.deepEqual(all.map((descriptor) => descriptor.manifest.name), ['alpha', 'beta']);
  assert.deepEqual(all[0]?.installFrom, {
    kind: 'url',
    url: 'https://cdn.example/alpha.zip',
  });
  assert.deepEqual(all[1]?.installFrom, {
    kind: 'url',
    url: 'https://registry.example/index.json',
  });
  assert.equal(all[0]?.source, 'remote');
});

test('search：query 命中名称或描述（大小写不敏感）', async () => {
  const source = new RemoteHttpSource('https://registry.example/index.json', async () => ({
    plugins: [
      manifestOf({ name: 'Alpha', version: '1' }),
      manifestOf({ name: 'gamma', version: '1', description: 'BETA 描述' }),
      manifestOf({ name: 'delta', version: '1', description: '别的' }),
    ],
  }));
  assert.deepEqual(
    (await source.search('alpha')).map((descriptor) => descriptor.manifest.name),
    ['Alpha'],
  );
  assert.deepEqual(
    (await source.search('beta')).map((descriptor) => descriptor.manifest.name),
    ['gamma'],
  );
  assert.deepEqual(await source.search('zzz'), []);
});

test('get：按唯一名命中；不存在返回 undefined', async () => {
  const source = new RemoteHttpSource('https://registry.example/index.json', async () => ({
    plugins: [manifestOf({ name: 'alpha', version: '1' })],
  }));
  assert.equal((await source.get('alpha'))?.manifest.name, 'alpha');
  assert.equal(await source.get('missing'), undefined);
});

test('索引不可达 / 形状不对 / 非数组 ⇒ 一律降级为空（离线可用）', async () => {
  const failing = new RemoteHttpSource('https://registry.example/index.json', async () => {
    throw new Error('ECONNREFUSED');
  });
  assert.deepEqual(await failing.search(), []);
  assert.deepEqual(await failing.search('x'), []);
  assert.equal(await failing.get('x'), undefined);

  const wrongShape = new RemoteHttpSource('https://registry.example/index.json', async () => 'text');
  assert.deepEqual(await wrongShape.search(), []);

  const undefinedPayload = new RemoteHttpSource('https://registry.example/index.json', async () => null);
  assert.deepEqual(await undefinedPayload.search(), []);
});
