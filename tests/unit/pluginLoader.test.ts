import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { PluginLoader } from '../../src/kernel/plugin/pluginLoader.ts';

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
