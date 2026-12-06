/**
 * 覆盖补测：目标目录里的 **0 覆盖小文件**。
 *
 * 这些文件只有 `export type` / `export { 类 }`（`verbatimModuleSyntax` 下类型导出被擦除），
 * 静态分析看得到、运行时却没人加载，覆盖率报告于是给 0%。判据同 wave3 的
 * `zeroCoverageOptions`：**动态 import 让模块体真正执行**——纯类型文件运行时导出为空，
 * 聚合桶文件必须能取到类构造器。
 *
 * 清单（目标文件所在目录的沉淀物）：
 * - `tool/memory/longTermMemoryTools.ts`（记住 / 回忆工具聚合桶）
 * - `tool/lsp/lspTools.ts`（LSP 工具族聚合桶）
 * - `tool/verify/**` 的 deps / options / 类型定义
 * - `util/pathLock/pathLockInfo.ts`、`util/commandCanonicalizer/*`、`util/verifyCommandRunner/*`
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

// 侧效用静态导入：让纯类型模块在模块图求值阶段真正被加载（动态 import 变量路径在
// 部分 V8 覆盖率口径下不计入，静态副作用导入可稳定把 0% 翻成 100%）。
import '../../../../src/kernel/util/pathLock/pathLockInfo.ts';
import '../../../../src/kernel/util/verifyCommandRunner/outputState.ts';
import '../../../../src/kernel/util/verifyCommandRunner/verifyCommandOutcome.ts';
import '../../../../src/kernel/util/commandCanonicalizer/shellAtom.ts';
import '../../../../src/kernel/util/commandCanonicalizer/shellAtomMode.ts';
import '../../../../src/kernel/util/commandCanonicalizer/shellWord.ts';
import '../../../../src/kernel/util/asyncChildProcess/runProcessOptions.ts';

const TYPE_ONLY_MODULES = [
  '../../../../src/kernel/adapters/tool/verify/verdictTypes.ts',
  '../../../../src/kernel/adapters/tool/verify/verdictTypes/verdictObservation.ts',
  '../../../../src/kernel/adapters/tool/verify/verdictTypes/verdictObserver.ts',
  '../../../../src/kernel/adapters/tool/verify/postWriteDiagnosticsPort/postWriteDiagnosticsWiring.ts',
  '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy/selfVerifyPolicyOptions.ts',
  '../../../../src/kernel/adapters/tool/verify/selfVerifyingToolPort/fakeCompletionProbe.ts',
  '../../../../src/kernel/adapters/tool/verify/selfVerifyingToolPort/runTestResult.ts',
  '../../../../src/kernel/adapters/tool/verify/selfVerifyingToolPort/selfVerifyWiring.ts',
  '../../../../src/kernel/adapters/tool/verify/testCountParser/testCountReport.ts',
  '../../../../src/kernel/adapters/tool/verify/testCountParser/testRunnerKind.ts',
  '../../../../src/kernel/adapters/tool/verify/selfVerifyCommandDetector/testSymptomRule.ts',
  '../../../../src/kernel/adapters/tool/verify/testCommandNarrower/narrowingRule.ts',
  '../../../../src/kernel/adapters/tool/verify/verdictTracer/verdictTracerWiring.ts',
  '../../../../src/kernel/adapters/tool/verify/turnEndCompletionGate/turnEndCompletionGateDeps.ts',
  '../../../../src/kernel/util/pathLock/pathLockInfo.ts',
  '../../../../src/kernel/util/commandCanonicalizer/shellAtom.ts',
  '../../../../src/kernel/util/commandCanonicalizer/shellAtomMode.ts',
  '../../../../src/kernel/util/commandCanonicalizer/shellWord.ts',
  '../../../../src/kernel/util/verifyCommandRunner/outputState.ts',
  '../../../../src/kernel/util/verifyCommandRunner/verifyCommandOutcome.ts',
  '../../../../src/kernel/util/asyncChildProcess/runProcessOptions.ts',
] as const;

const BARREL_MODULES = [
  '../../../../src/kernel/adapters/tool/memory/longTermMemoryTools.ts',
  '../../../../src/kernel/adapters/tool/lsp/lspTools.ts',
] as const;

test('0 覆盖小文件：纯类型模块可被运行时加载，且运行时导出为空', async () => {
  for (const path of TYPE_ONLY_MODULES) {
    const loaded: object = await import(path);
    assert.equal(typeof loaded, 'object', path);
    assert.deepEqual(Object.keys(loaded), [], `${path} 应只有类型导出`);
  }
});

test('0 覆盖小文件：聚合桶加载后能取到类构造器', async () => {
  const memoryBarrel: object = await import(BARREL_MODULES[0]);
  assert.deepEqual(Object.keys(memoryBarrel).sort(), ['RecallTool', 'RememberTool']);
  const lspBarrel: object = await import(BARREL_MODULES[1]);
  assert.equal(Object.keys(lspBarrel).length, 8);
  for (const [name, value] of Object.entries(lspBarrel)) {
    assert.ok(value instanceof Function, name);
  }
});

test('0 覆盖小文件：重复加载命中模块缓存（同一模块对象）', async () => {
  const [first, second] = await Promise.all([import(TYPE_ONLY_MODULES[0]), import(TYPE_ONLY_MODULES[0])]);
  assert.equal(first, second);
});
