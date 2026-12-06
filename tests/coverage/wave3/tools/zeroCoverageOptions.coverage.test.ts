/**
 * 覆盖补测：目标目录里的 **0 覆盖小文件**（按 `.tmp/cov-rows3.csv`）。
 *
 * 这四个文件只有接口声明 + 值导入（`verbatimModuleSyntax` 下导入会保留），故"覆盖"的
 * 判据是**模块被运行时加载**：动态 import 后断言其运行时导出为空（证明接口已被类型擦除，
 * 同时模块体与其值导入确实执行过）。
 *
 * 清单：
 * - `tool/shell/shellTool/shellToolOptions.ts`
 * - `tool/shell/shellInteractiveTool/shellInteractiveToolOptions.ts`
 * - `tool/shell/processTreeKiller/processTreeKillerOptions.ts`
 * - `tool/verify/turnEndCompletionGate/turnEndCompletionGateDeps.ts`
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

const paths = [
  '../../../../src/kernel/adapters/tool/shell/shellTool/shellToolOptions.ts',
  '../../../../src/kernel/adapters/tool/shell/shellInteractiveTool/shellInteractiveToolOptions.ts',
  '../../../../src/kernel/adapters/tool/shell/processTreeKiller/processTreeKillerOptions.ts',
  '../../../../src/kernel/adapters/tool/verify/turnEndCompletionGate/turnEndCompletionGateDeps.ts',
] as const;

test('0 覆盖小文件：模块可被运行时加载，且只有类型导出（运行时导出为空）', async () => {
  for (const path of paths) {
    const loaded: object = await import(path);
    assert.equal(typeof loaded, 'object', path);
    assert.deepEqual(Object.keys(loaded), [], `${path} 应只有类型导出`);
  }
});

test('0 覆盖小文件：重复加载幂等（模块缓存不改变导出面）', async () => {
  const [first, second] = await Promise.all([import(paths[0]), import(paths[0])]);
  assert.equal(first, second);
});
