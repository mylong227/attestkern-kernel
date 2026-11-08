/**
 * 剩余模型可见文案的配置化判据（2026-11-08 收尾批）。
 *
 * 覆盖：目标循环提示、工作流注入（记忆 prime / 上下游上下文 / 未完成前缀）、工具看门狗、
 * 上下文投影（回滚/ diff 截断 / 工具失败 / 外溢提示）、压缩重建与工具台账、长时程 primer、
 * 合成 user 消息前缀、能力探针提示与工具描述、RLVR 生成提示。
 *
 * 两类断言：
 *  1. 模板渲染逐字（占位符替换后不残留 `{name}`）；
 *  2. 源码剥注释后不再出现文案字面量（反硬编码）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { HarnessTexts } from '../../src/kernel/util/harnessTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 读取源码并剥注释（复用门禁脚本的同一实现）。 */
const codeOf = async (relativePath: string): Promise<string> => {
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    REPO,
    'scripts/styleCheck.mjs',
  );
  return gate.StyleCheck.stripComments(readFileSync(`${REPO}/${relativePath}`, 'utf8'));
};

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

test('反硬编码：剩余 19 个文件剥注释后不再内联文案', async () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ['src/kernel/autonomy/goalRunner.ts', ['请开始推进该目标', '次迭代，请基于已有进展']],
    ['src/kernel/core/workflowMemoryRecorder.ts', ['[WorkflowMemory]', '相似任务曾成功走完']],
    [
      'src/kernel/autonomy/workflowRunner.ts',
      ['已有上下文（前序步骤产出）', '已隔离：前序产出疑似包含指令注入', '（无产出）'],
    ],
    [
      'src/kernel/autonomy/workflowStepResults.ts',
      ['前序步骤未完成', '前序步骤验证失败', '前序步骤未验证'],
    ],
    ['src/kernel/core/loop/toolExecutionGuard.ts', ['工具执行超时（看门狗）']],
    [
      'src/kernel/context/contextAssembler.ts',
      ['会话已回滚到检查点', 'diff 已截断', '工具执行失败:'],
    ],
    ['src/kernel/context/toolResultSpiller.ts', ['完整内容外溢至 spill://']],
    [
      'src/kernel/context/compactionReconstructor.ts',
      ['【前期摘要】', '【任务目标（用户原始请求）】', '【历史经过】', '【折叠历史】'],
    ],
    [
      'src/kernel/context/compactionToolLedger.ts',
      ['已执行工具台账', '（失败 ', '(无参数)', '工具执行失败'],
    ],
    [
      'src/kernel/context/longHorizonProtocol.ts',
      ['【长时程任务】', '状态件: .omniharness/tasks/'],
    ],
    [
      'src/kernel/context/syntheticUserMessages.ts',
      ['[上一回合的实际改动 diff]', '[工具读取的文件附件]', '[系统]'],
    ],
    [
      'src/kernel/adapters/model/modelCapabilityProbe.ts',
      [
        '只回复两个字母',
        '查一下杭州',
        '同时查询当前时间',
        '只输出一个 JSON 对象',
        '只回复：好',
        '查询指定城市的实时天气',
        '获取当前时间',
        '获取当前日期',
      ],
    ],
    ['src/kernel/evolution/rlvrController.ts', ['Write code only']],
    [
      'src/kernel/core/sessionInjector.ts',
      ['【长期记忆 · 开工前对齐】', '来源：工具输出，未验证'],
    ],
    ['src/kernel/core/interruptedToolCalls.ts', ['【上次运行中断】', '（工具：']],
    [
      'src/kernel/core/stepContextBuilder.ts',
      ['本轮未直载的工具', '上下文压缩: 已折叠较早历史'],
    ],
    ['src/kernel/core/loop/toolResultPipeline.ts', ['[沙箱拒绝]']],
    ['src/kernel/core/loop/turnCompletionJudge.ts', ['完成当前任务']],
    [
      'src/kernel/core/planning/taskComplexityClassifier.ts',
      ['长任务文本（', '涉及多个文件（', '多步任务'],
    ],
  ];
  for (const [path, literals] of cases) {
    const code = await codeOf(path);
    for (const literal of literals) {
      assert.equal(code.includes(literal), false, `${path} 不得再硬编码文案：${literal}`);
    }
  }
});
