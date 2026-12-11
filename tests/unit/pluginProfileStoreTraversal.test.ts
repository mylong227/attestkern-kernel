/** 插件集 Profile 存储的路径安全（2026-11-07 审计 P1-14 回归）。 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PluginProfileStore } from '../../src/kernel/plugin/pluginProfileStore.ts';

test('PluginProfileStore：get/delete 只接受安全 id（目录穿越被拒）', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-profile-store-'));
  try {
    const store = new PluginProfileStore(workspace);
    store.save({ name: 'Coding Mode', plugins: [] });
    assert.ok(store.get('coding-mode') !== undefined);
    // 合法 id 的 delete 生效。
    assert.equal(store.delete('does-not-exist'), false);
    // 穿越形态一律拒绝（既不读也不删）。
    for (const evil of ['../coding-mode', '../../x', '..', '.', 'a/b', 'a\\b', 'CON', '']) {
      assert.equal(store.get(evil), undefined, `get 不应接受 ${evil}`);
      assert.equal(store.delete(evil), false, `delete 不应接受 ${evil}`);
    }
    assert.ok(store.get('coding-mode') !== undefined, '越界请求不得影响既有 profile');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('PluginProfileStore：save 归一化后仍可读回', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-profile-store-'));
  try {
    const store = new PluginProfileStore(workspace);
    const id = store.save({ name: 'My  Profile!', plugins: ['p1'], description: 'd' });
    assert.equal(id, 'my-profile');
    assert.equal(store.get(id)?.plugins[0], 'p1');
    assert.equal(existsSync(join(workspace, '.attestkern', 'pluginProfiles', `${id}.json`)), true);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
