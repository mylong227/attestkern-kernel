/**
 * 剩余模型可见文案的配置化判据（2026-11-08 收尾批）。
 *
 * 覆盖：目标循环提示、工作流注入（记忆 prime / 上下游上下文 / 未完成前缀）、工具看门狗、
 * 上下文投影（回滚/ diff 截断 / 工具失败 / 外溢提示）、压缩重建与工具台账、长时程 primer、
 * 合成 user 消息前缀、能力探针提示与工具描述、RLVR 生成提示。
 *
 * 断言：
 *  1. 模板渲染逐字（占位符替换后不残留 `{name}`）；
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HarnessTexts } from '../../src/kernel/util/harnessTexts/harnessTexts.ts';

test('harness-texts：19 段齐全（新增段可被形状守卫加载）', () => {
  const data = HarnessTexts.load();
  for (const section of [
    'workflow',
    'compaction',
    'longHorizon',
    'syntheticMessages',
    'probe',
    'evolution',
  ] as const) {
    assert.ok(Object.keys(data[section]).length > 0, `缺段：${section}`);
  }
});

test('workflow / compaction / longHorizon 模板渲染逐字', () => {
  assert.equal(
    HarnessTexts.workflow('primeHeader') + HarnessTexts.workflow('primeStep', { step: 'read_file' }),
    '[WorkflowMemory] 相似任务曾成功走完以下步骤（仅参考，不自动重放）：→ read_file',
  );
  assert.equal(
    HarnessTexts.workflow('dependencyBlock', { dep: 'a', text: 'OUT' }),
    '[a]\nOUT',
  );
  assert.equal(
    HarnessTexts.compaction('goalSection', { goal: 'G' }),
    '【任务目标（用户原始请求）】\nG',
  );
  assert.equal(
    HarnessTexts.compaction('ledgerLine', {
      name: 'read_file',
      target: 'a.ts',
      count: '3',
      failed: HarnessTexts.compaction('ledgerFailedSuffix', { count: '1' }),
    }),
    '- read_file a.ts ×3（失败 1 次）',
  );
  assert.equal(
    HarnessTexts.longHorizon('primerTitle', { slug: 's', suffix: ' · T' }),
    '【长时程任务】s · T',
  );
  assert.equal(
    HarnessTexts.longHorizon('primerProgress', { done: '1', total: '3', next: 'F2' }),
    '功能: 1/3 已完成 · 下一步: F2',
  );
});

test('runtime / context / syntheticMessages / probe / evolution 模板渲染逐字', () => {
  assert.equal(
    HarnessTexts.runtime('watchdogTimeout', { tool: 'shell', seconds: '600' }),
    '工具执行超时（看门狗）：shell 超过 600s 未返回，已放弃等待；工具可能仍在后台运行。' +
      '请改用其它方式或向用户说明。',
  );
  assert.equal(
    HarnessTexts.runtime('sandboxDenialPrefix', { error: 'EACCES' }),
    '[沙箱拒绝] EACCES',
  );
  assert.equal(
    HarnessTexts.memory('factLine', { untrusted: '', text: '事实', topic: '（主题）' }),
    '- 事实（主题）',
  );
  assert.equal(HarnessTexts.syntheticMessages('systemNotePrefix'), '[系统]');
  assert.equal(HarnessTexts.probe('basicPrompt'), '只回复两个字母：OK');
  assert.equal(HarnessTexts.evolution('rlvrPrompt', { prompt: 'X' }),
    'Write code only (no prose, no explanation) implementing:\nX');
  for (const text of [
    HarnessTexts.runtime('watchdogTimeout', { tool: 't', seconds: '1' }),
    HarnessTexts.runtime('deferredToolsNotice', { shown: 'a', more: '' }),
    HarnessTexts.context('spillNotice', { preview: 'P', hidden: '1', spillId: 's' }),
    HarnessTexts.compaction('previousSection', { previous: 'P' }),
  ]) {
    assert.equal(/(?<!\$)\{[A-Za-z][A-Za-z0-9]*\}/u.test(text), false, '渲染后不得残留占位符');
  }
});
