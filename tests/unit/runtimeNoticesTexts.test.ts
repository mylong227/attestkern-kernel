/**
 * 运行期注入提示的配置化判据（2026-11-08 文案外置，turnRunner / stepRunner / stepToolExecutor）。
 *
 * 这批文案此前散落在三个核心类里：预算熔断/提醒、模型瞬时错误、输出截断续写、上下文超窗、
 * 模型过载降级、收尾交接、工具门禁/解析/执行异常、资源域失败、毒工具提示、回滚墓碑。
 * 现全部走 `defaults/harness-texts.json#runtime`。本文件钉住：
 *  1. 模板渲染逐字（占位符替换后不残留 `{name}`）；
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HarnessTexts } from '../../src/kernel/util/harnessTexts/harnessTexts.ts';

test('runtime：预算/重试/续写模板渲染逐字且无残留占位符', () => {
  assert.equal(HarnessTexts.runtime('budgetExceededNotice'), '【预算熔断】模型调用成本已达硬预算上限，本回合停止步进。');
  assert.equal(
    HarnessTexts.runtime('stepRetryNotice', { message: '429', attempt: '1', max: '3' }),
    '【模型瞬时错误】429——模型层退避重试已耗尽，正在重试本步（1/3）。',
  );
  const soft = HarnessTexts.runtime('softBudgetNotice', { usage: '9000', budget: '8000' });
  assert.ok(soft.includes('9000') && soft.includes('8000'));
  assert.equal(
    HarnessTexts.runtime('outputTruncatedNotice', { recoveries: '2', max: '3' }),
    '【输出截断】模型输出达到 token 上限，正在续写（2/3）。',
  );
  assert.equal(
    HarnessTexts.runtime('modelOverloadNotice', { fallback: 'backup-model' }),
    '【模型过载】主模型不可用，切换到备用模型 backup-model 重试。',
  );
  for (const text of [soft, HarnessTexts.runtime('hardBudgetNotice', { usage: '1', budget: '1' })]) {
    assert.equal(/(?<!\$)\{[A-Za-z][A-Za-z0-9]*\}/u.test(text), false, '渲染后不得残留占位符');
  }
});

test('runtime：工具异常/资源域/回滚模板渲染逐字且无残留占位符', () => {
  assert.equal(
    HarnessTexts.runtime('poisonToolNotice', { tool: 'shell', count: '3', error: 'exit 1' }),
    '【工具异常】shell 已连续失败 3 次（最近错误：exit 1）。请先诊断根因：检查参数是否越界/资源是否存在、' +
      '换用其它工具，或向用户说明障碍——不要原样重试。',
  );
  assert.equal(
    HarnessTexts.runtime('resourceLockFailed', { tool: 'write_file', error: 'boom' }),
    '资源域获取失败（write_file）：boom',
  );
  assert.equal(
    HarnessTexts.runtime('toolExecutionError', { message: 'boom' }),
    '工具执行异常: boom',
  );
  assert.equal(HarnessTexts.runtime('rollbackNote', { callId: 'c1' }), '已回滚（调用 c1）');
  assert.equal(
    HarnessTexts.runtime('toolArgsParseFailed', { reason: 'bad json' }),
    '工具参数解析失败，已拒绝执行：bad json。请重新发起该工具调用并给出合法 JSON 参数。',
  );
});
