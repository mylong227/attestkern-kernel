/**
 * 插件域判据补充（2026-11-13 二轮审查闭环）：
 *  - `PluginRegistry.sanitizeName`：不可信 manifest.name 的白名单收口（../ 逃逸 plugin-store 修复）；
 *  - `PluginLoader.readManifest`：两份 manifest 读取器收敛后的容错语义（坏 JSON ⇒ 空对象，不炸列表）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';
import { PluginLoader } from '../../src/kernel/plugin/pluginLoader.ts';

test('sanitizeName：路径逃逸/原型键/非法字符一律回退安全占位；合法名原样', () => {
  assert.equal(PluginRegistry.sanitizeName('../evil'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('..\\evil'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('a/b'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName(''), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('__proto__'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('ok-name.1'), 'ok-name.1');
  assert.equal(PluginRegistry.sanitizeName('a'.repeat(64)), 'a'.repeat(64));
  assert.equal(PluginRegistry.sanitizeName('a'.repeat(65)), 'plugin', '超长名回退');
});

test('PluginLoader.readManifest：坏 JSON / 非对象 ⇒ 空对象（列表不炸），合法清单透传', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omni-manifest-'));
  try {
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, '{"name": "unclosed', 'utf8');
    assert.deepEqual(PluginLoader.readManifest(broken), {});

    const nonObject = join(dir, 'nonobject.json');
    writeFileSync(nonObject, '[1,2,3]', 'utf8');
    assert.deepEqual(PluginLoader.readManifest(nonObject), {});

    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify({ name: 'demo', entry: 'index.js' }), 'utf8');
    const manifest = PluginLoader.readManifest(good);
    assert.equal(manifest.name, 'demo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
