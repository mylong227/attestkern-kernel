/**
 * 覆盖补测：`src/runtime-public.ts`（`@omniharness/kernel/runtime` 再导出桶）。
 *
 * 该文件零逻辑，只有 112 条 `export * from`。它对覆盖率的唯一贡献是「被 import 时把每条
 * 再导出都执行一遍」——因此本判据的价值在于**钉住桶的可加载性与关键符号可达性**：
 * 任一条深路径被改名/删除/循环依赖打断，import 即失败，而不是在消费方运行期才炸。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import * as runtime from '../../../../src/runtime-public.ts';

test('runtime-public：整桶可加载，且导出面不是空壳', () => {
  // 113 条 re-export 合起来必须产生足够宽的运行时导出面；只有少数类型再导出时这里才会掉。
  assert.ok(Object.keys(runtime).length > 80, `再导出面过窄：${Object.keys(runtime).length}`);

  // 关键类/常量逐个点名（任一条深路径断裂，import 会先失败；这里再钉住符号名本身）。
  assert.ok(runtime.Runtime !== undefined, 'composition/runtime 的 Runtime 必须可达');
  assert.ok(runtime.ServiceKeys !== undefined, 'composition/serviceKeys 的 ServiceKeys 必须可达');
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

test('runtime-public：再导出的纯工具可直接调用（不是仅类型导出）', () => {
  assert.equal(runtime.ArrayAt.at([1, 2, 3], 1), 2);
  assert.equal(new runtime.LocalDay(new Date('2026-01-02T03:04:05.000Z')).key.length, 10);
  assert.equal(
    runtime.SecretRedactor.redactText('token=sk-abcdefghijklmnop').includes('sk-abcdefghijklmnop'),
    false,
  );
});
