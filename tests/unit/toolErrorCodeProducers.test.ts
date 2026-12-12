/**
 * `ToolErrorCode` 值表的生产者判据（R4/p03-3）。
 *
 * 背景：值表声称 6 类失败全覆盖，但 `timeout` / `execution-error` / `invalid-arguments`
 * 曾**零生产者**——挂死超时、工具抛异常、参数非法只留中文文案，下游只能匹配文案分类
 * （文案一改分类就失效）。本判据把「值表每个码至少一个生产者」钉死：
 *
 *  1. 登记表按 `Record<ToolErrorCode, …>` 标注 ⇒ 新增码不登记即 **编译失败**（静态判据）；
 *  2. 每个码登记的生产者常量必须**存在且等于该码**（运行时判据，防登记表写错/漂移）；
 *  3. 三个曾经死掉的大类另做**行为判据**：真实执行路径抛出的错误 / 解析器返回的诊断里
 *     必须带对应机读码（不是只登记一个字符串）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TOOL_ERROR_CODES } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolErrorCode } from '../../src/contracts/ports/tool/tool/toolResult/toolErrorCode.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import { ToolArgumentParser } from '../../src/kernel/adapters/model/toolArgumentParser.ts';
import { ReadFileTool } from '../../src/kernel/adapters/tool/fs/readFileTool.ts';
import { StepToolCapflow } from '../../src/kernel/core/stepToolCapflow.ts';
import { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { ToolExecutionError } from '../../src/kernel/core/loop/toolExecutionError.ts';
import { ToolExecutionGuard } from '../../src/kernel/core/loop/toolExecutionGuard.ts';
import { ToolResultPipeline } from '../../src/kernel/core/loop/toolResultPipeline.ts';

/**
 * 值表 → 生产者常量的登记表（`Record` 标注即编译期穷尽检查）。
 *
 * 每个值都是**生产者模块导出的机读码常量**，不是手写字符串：生产者改名/改值会在这里
 * 直接暴露；新码不进表则 tsc 报错（`Record<ToolErrorCode, …>` 缺键）。
 */
const PRODUCERS: Readonly<Record<ToolErrorCode, ToolErrorCode>> = {
  'invalid-arguments': ToolArgumentParser.INVALID_ARGUMENTS_CODE,
  'policy-denial': StepToolExecutor.GATE_EXCEPTION_CODE,
  'sandbox-denial': ToolResultPipeline.SANDBOX_DENIAL_CODE,
  timeout: ToolExecutionError.TIMEOUT_CODE,
  'execution-error': ToolExecutionError.EXECUTION_ERROR_CODE,
  'not-found': ReadFileTool.NOT_FOUND_CODE,
};

test('每个机读码都有在仓生产者（登记表穷尽 + 常量一致）', () => {
  for (const code of TOOL_ERROR_CODES) {
    assert.equal(PRODUCERS[code], code, `码 ${code} 的生产者常量必须等于码本身`);
  }
  assert.deepEqual(
    Object.keys(PRODUCERS).sort(),
    [...TOOL_ERROR_CODES].sort(),
    '登记表与值表必须逐项对应（多登记/漏登记都是漂移）',
  );
});

test('CapFlow 拒绝也是 policy-denial 的生产者（不重复登记码位，但必须同值）', () => {
  assert.equal(StepToolCapflow.POLICY_DENIAL_CODE, 'policy-denial');
});

test('invalid-arguments：解析器的失败诊断带机读码（不是只有中文串）', () => {
  // 括号类型不匹配（`{...]`）不可确定性修复 ⇒ 解析器必须给出机读码。
  const parsed = ToolArgumentParser.parseDetailed('{"path": "a.ts"]');
  assert.equal(parsed.errorCode, 'invalid-arguments');
  assert.ok((parsed.error ?? '').length > 0, '人读原因仍要给出（模型可见）');
});

test('timeout / execution-error：护栏抛出的失败带机读码，取消不伪装成失败', () => {
  const timeout = ToolExecutionError.timeout('看门狗到点');
  assert.equal(ToolExecutionError.codeOf(timeout), 'timeout');
  assert.equal(ToolExecutionError.is(timeout), true);

  // 非带码异常原样穿透（身份不变），记录点按 `execution-error` 归类（fail-closed 不静默成功）。
  const raw = new Error('spawn ENOENT');
  assert.equal(ToolExecutionError.codeOf(raw), 'execution-error');
  assert.equal(ToolExecutionError.codeOf(new Error('unknown')), 'execution-error');
  assert.equal(ToolExecutionError.codeOf('not-an-error'), 'execution-error');
});

test('看门狗超时真的从护栏抛出带码失败（timeout，不是泛化异常）', async () => {
  const guard = new ToolExecutionGuard(
    {
      name: 'hanging',
      list: () => [],
      execute: async () => new Promise<never>(() => undefined),
    } as unknown as ToolPort,
    10,
  );
  await assert.rejects(
    () =>
      guard.execute(
        { id: 'c-timeout', name: 'shell', arguments: { command: 'sleep 999' } },
        { sessionId: 's', workspaceRoot: '.' },
      ),
    (error: unknown) =>
      ToolExecutionError.is(error) && ToolExecutionError.codeOf(error) === 'timeout',
  );
});
