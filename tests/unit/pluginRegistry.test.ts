import { afterEach, describe, test } from 'vitest';
import assert from 'node:assert/strict';

import { PluginRegistry } from '../../src/kernel/plugin/pluginRegistry.ts';

const REGISTRY_ENV = 'ATTESTKERN_REGISTRY_URL';
const savedRegistryEnv = process.env[REGISTRY_ENV];

describe('PluginRegistry：远程源装配门（R18 E8）', () => {
  afterEach(() => {
    // P1-1：宿主导出 ATTESTKERN_REGISTRY_URL 会污染缺省断言——每例还原。
    if (savedRegistryEnv === undefined) delete process.env[REGISTRY_ENV];
    else process.env[REGISTRY_ENV] = savedRegistryEnv;
  });

  test('缺省（无 registryUrl / 无 env）⇒ 解析结果为空串（仅本地源，不构造 RemoteHttpSource）', () => {
    const registry = new PluginRegistry({ pluginsDir: 'D:/attestkern-nonexistent-plugins' });
    // 构造器契约：解析结果固化回 options.registryUrl（注释明说供调用方与测试核对）；
    // 空串 ⇒ sources 装配分支不创建 RemoteHttpSource（resolvedRegistryUrl !== '' 门）。
    assert.equal(registry.options.registryUrl, '');
  });

  test('显式 registryUrl ⇒ 固化为该地址（远程源装配）', () => {
    const registry = new PluginRegistry({
      pluginsDir: 'D:/attestkern-nonexistent-plugins',
      registryUrl: 'https://mirror.corp/idx.json',
    });
    assert.equal(registry.options.registryUrl, 'https://mirror.corp/idx.json');
  });
});

describe('PluginRegistry：env 覆盖生效（R18 P1-1 补）', () => {
  test('ATTESTKERN_REGISTRY_URL 显式设置 ⇒ 固化为该地址', () => {
    process.env[REGISTRY_ENV] = 'https://env.corp/idx.json';
    const registry = new PluginRegistry({ pluginsDir: 'D:/attestkern-nonexistent-plugins' });
    assert.equal(registry.options.registryUrl, 'https://env.corp/idx.json');
  });
});
