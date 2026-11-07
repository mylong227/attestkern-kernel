// M23 plugin 端到端通电判据——断线清偿：此前开启 plugin.enabled 只装配句柄、不装载任何插件。
//
// 覆盖：createOmniKernel 启动即装载（仓库内 fixture 插件 → 工具落注册表）、坏插件逐件告警
// 不断链、capabilities() 三栈如实汇报、plugin/capability 入 passthroughSections（可读副本）。
//
// 为什么 fixture 放仓库内而不是临时目录：vitest（vite）会把动态 import 拦进自身模块图，
// 项目外路径（%TEMP%）解析必败；生产 node 无此限制（dist 冒烟已验证全链）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OmniKernel } from '../../src/kernel/bootstrap/createOmniKernel.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import type { OmniHarnessConfig } from '../../src/contracts/ports/config/omniHarnessConfig.ts';

const fixturesRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'fixtures');

test('createOmniKernel：plugin.enabled ⇒ 启动即装载（create() 内 await pluginStack.loadInstalled()），插件工具落注册表，capabilities 如实汇报', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-e2e-'));
  try {
    const kernel = await OmniKernel.create({
      workspaceRoot: root,
      config: { plugin: { enabled: true, permissions: ['fs.read'], dir: join(fixturesRoot, 'plugins') } },
    });
    try {
      const capabilities = kernel.capabilities();
      assert.equal(capabilities.pluginStack, true);
      assert.equal(capabilities.mediaStack, true);
      assert.equal(capabilities.capabilityStack, false);
      const names = kernel.runtime.tools.list().map((definition) => definition.name);
      assert.ok(names.includes('plugin_hello'), `插件工具应在注册表：${names.join(', ')}`);
      // passthrough：ResolvedConfig 副本可读（此前恒 undefined）
      assert.equal(kernel.config.plugin?.enabled, true);
    } finally {
      await kernel.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('createOmniKernel：坏插件逐件告警不断链（内核照常启动）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-bad-'));
  try {
    const kernel = await OmniKernel.create({
      workspaceRoot: root,
      config: { plugin: { enabled: true, permissions: ['fs.read'], dir: join(fixturesRoot, 'plugins-broken') } },
    });
    try {
      const names = kernel.runtime.tools.list().map((definition) => definition.name);
      assert.ok(!names.includes('plugin_hello'));
      assert.equal(kernel.capabilities().pluginStack, true);
    } finally {
      await kernel.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ConfigFactory：缺省关（pluginStack/capabilityStack undefined）；passthrough 副本可读', () => {
  const base = {
    workspaceRoot: mkdtempSync(join(tmpdir(), 'pf-')),
    model: new MockModel(),
  } as unknown as OmniHarnessConfig;
  try {
    const resolved = ConfigFactory.build(base);
    assert.equal(resolved.pluginStack, undefined);
    assert.equal(resolved.capabilityStack, undefined);
    assert.equal(resolved.plugin, undefined);
    assert.ok(resolved.mediaStack !== undefined); // 恒装配

    const enabled = ConfigFactory.build({
      ...base,
      plugin: { enabled: true, permissions: ['fs.read'] },
      capability: { enabled: true },
    } as OmniHarnessConfig);
    assert.ok(enabled.pluginStack !== undefined);
    assert.ok(enabled.capabilityStack !== undefined);
    assert.equal(enabled.plugin?.enabled, true);
    assert.equal(enabled.capability?.enabled, true);
  } finally {
    rmSync(base.workspaceRoot, { recursive: true, force: true });
  }
});
