import { describe, test } from 'vitest';
import assert from 'node:assert/strict';

import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';

describe('PluginRegistry：远程源装配门（R18 E8）', () => {
  test('缺省（无 registryUrl / 无 env）⇒ 解析结果为空串（仅本地源，不构造 RemoteHttpSource）', () => {
    const registry = new PluginRegistry({ pluginsDir: 'D:/omni-nonexistent-plugins' });
    // 构造器契约：解析结果固化回 options.registryUrl（注释明说供调用方与测试核对）；
    // 空串 ⇒ sources 装配分支不创建 RemoteHttpSource（resolvedRegistryUrl !== '' 门）。
    assert.equal(registry.options.registryUrl, '');
  });

  test('显式 registryUrl ⇒ 固化为该地址（远程源装配）', () => {
    const registry = new PluginRegistry({
      pluginsDir: 'D:/omni-nonexistent-plugins',
      registryUrl: 'https://mirror.corp/idx.json',
    });
    assert.equal(registry.options.registryUrl, 'https://mirror.corp/idx.json');
  });
});
