/**
 * 覆盖补测：`src/runtimePublic.ts`（`@attestkern/kernel/runtime` 再导出桶）。
 *
 * 过渡入口改为具名导出后，存量宿主仍应能加载入口并使用原有的运行时值。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import * as runtime from '../../../../src/runtimePublic.ts';

test('runtimePublic：整桶可加载，且导出面不是空壳', () => {
  assert.ok(Object.keys(runtime).length > 80, `再导出面过窄：${Object.keys(runtime).length}`);

  // 关键类/常量逐个点名（任一条深路径断裂，import 会先失败；这里再钉住符号名本身）。
  assert.ok(runtime.Runtime !== undefined, 'composition/runtime 的 Runtime 必须可达');
  assert.ok(runtime.ServiceKeys !== undefined, 'composition/serviceKeys 的 ServiceKeys 必须可达');
  assert.equal(new runtime.PermissionDeniedError('demo', []).pluginName, 'demo');
  assert.ok(runtime.ConfigFactory !== undefined, 'config/configFactory 的 ConfigFactory 必须可达');
  assert.ok(runtime.ConfigFile !== undefined, 'config/configFile 的 ConfigFile 必须可达');
  assert.ok(runtime.Agent !== undefined, 'core/agent 的 Agent 必须可达');
  assert.ok(runtime.Container !== undefined, 'core/container 的 Container 必须可达');
  assert.ok(runtime.ToolGate !== undefined, 'core/toolGate 的 ToolGate 必须可达');
  assert.ok(runtime.WorkerRegistry !== undefined, 'worker/workerRegistry 的 WorkerRegistry 必须可达');
  assert.ok(runtime.SupervisorKernel !== undefined, 'supervisor/supervisorKernel 必须可达');
  assert.ok(runtime.EnforcementModeResolver !== undefined, 'security/enforcementModeResolver 必须可达');
  assert.ok(runtime.SsrfGuard !== undefined, 'security/ssrfGuard 必须可达');
  assert.ok(runtime.SecretRedactor !== undefined, 'util/secretRedactor 必须可达');
  assert.ok(runtime.ArrayAt !== undefined, 'util/arrayAt 必须可达');
  assert.ok(runtime.LocalDay !== undefined, 'util/localDay 必须可达');
});

test('runtimePublic：宿主可用内置插件源装配注册表并离线查询', async () => {
  const source: runtime.RegistrySource = new runtime.BundledSource(
    [{ name: 'sample', version: '1', downloadUrl: 'https://example.invalid/sample.ohb' }],
    '.',
  );
  const registry = new runtime.PluginRegistry({
    pluginsDir: '.',
    registryUrl: runtime.DEFAULT_REGISTRY_URL,
    sources: [source],
  });
  const plugin = await registry.get('sample');
  assert.equal(plugin?.source, 'bundled');
  assert.equal(plugin?.manifest.name, 'sample');
  assert.equal(await registry.get('missing'), undefined);
});

test('runtimePublic：再导出的纯工具可直接调用（不是仅类型导出）', () => {
  assert.equal(runtime.ArrayAt.at([1, 2, 3], 1), 2);
  assert.equal(new runtime.LocalDay(new Date('2026-01-02T03:04:05.000Z')).key.length, 10);
  assert.equal(
    runtime.SecretRedactor.redactText('token=sk-abcdefghijklmnop').includes('sk-abcdefghijklmnop'),
    false,
  );
});
