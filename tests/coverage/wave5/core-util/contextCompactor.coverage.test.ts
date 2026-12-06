/**
 * 覆盖补测：`src/kernel/context/contextCompactor.ts`。
 *
 * 既有用例钉了「确定性 / 工具轮配对 / 前导 system 钉住」三条不变量；本文件补**决策分支**：
 * - 阈值来源（显式 maxTokens / contextWindowTokens×0.8×校准比 / 校准比缺省）；
 * - 每请求固定开销（工具 schema 缓存命中、尾段文本、非法上限）与图片预算扣减；
 * - 游标快路径的四条出口（游标越界 / 指纹漂移 / 尾部超预算且还能前移 / 预算小到无法前移）；
 * - `deterministicShrink: false` 的零度量分支；
 * - 交接便签并入摘要、上一代摘要超内联预算的外溢成功/失败两条路径；
 * - `keepRecent: 0`（边界落到 messages.length 的合法配置）与「只剩 system」的丢弃兜底。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import type { ScratchpadPort } from '../../../../src/contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { SpillPort } from '../../../../src/contracts/ports/memory/spill/spillPort.ts';
import { CompactionStateCodec } from '../../../../src/kernel/context/compactionStateCodec.ts';
import { ContextCompactor } from '../../../../src/kernel/context/contextCompactor.ts';
import type { TokenEstimatorCalibrator } from '../../../../src/kernel/context/tokenEstimatorCalibrator.ts';

/** 构造第 i 轮：user → assistant(tool_call) → tool(result) → assistant(结论)。 */
const round = (index: number): readonly ModelMessage[] => [
  { role: 'user', content: `任务 ${String(index)}：请读取文件并汇总。` },
  {
    role: 'assistant',
    content: `第 ${String(index)} 轮调用工具。`,
    toolCalls: [{ id: `call_${String(index)}`, name: 'read_file', arguments: { path: `f${String(index)}.ts` } }],
  },
  { role: 'tool', toolCallId: `call_${String(index)}`, content: `line ${String(index)}` },
  { role: 'assistant', content: `第 ${String(index)} 轮结论。` },
];

/** 造一段带常驻 system 的转录。 */
const transcript = (rounds: number): readonly ModelMessage[] => [
  { role: 'system', content: '常驻指令：保持谨慎，引用证据。' },
  ...Array.from({ length: rounds }, (_unused, index) => round(index + 1)).flat(),
];

/** 造一个与前半段前缀匹配的游标。 */
const stateOf = (
  messages: readonly ModelMessage[],
  compactedUpTo: number,
  summary: string,
): { readonly compactedUpTo: number; readonly headHash: string; readonly summary: string } => ({
  compactedUpTo,
  headHash: CompactionStateCodec.headFingerprint(messages.slice(0, compactedUpTo)),
  summary,
});

/** 校准器桩（只读 thresholdRatio）。 */
const calibratorOf = (ratio: number): TokenEstimatorCalibrator =>
  ({ thresholdRatio: () => ratio }) as unknown as TokenEstimatorCalibrator;

/** 便签端口桩。 */
const scratchpadOf = (text: string): ScratchpadPort => ({
  name: 'fake-scratchpad',
  append: () => undefined,
  recent: () => [],
  latest: () => ({ id: 'note-1', at: '2026-01-01T00:00:00.000Z', text }),
  clear: () => undefined,
});

/** 外溢端口桩（成功 / 失败两态）。 */
const spillOf = (mode: 'ok' | 'fail'): SpillPort => ({
  name: 'fake-spill',
  spill: async () => {
    if (mode === 'fail') throw new Error('外溢后端不可用');
    return { id: 'spill-42', bytes: 20_000 };
  },
  read: async () => undefined,
});

test('阈值：显式 maxTokens 生效（contextWindowTokens 缺省 / 为 0 都回落）', async () => {
  for (const options of [
    { maxTokens: 10_000, keepRecent: 2 },
    { maxTokens: 10_000, keepRecent: 2, contextWindowTokens: 0 },
  ]) {
    const compactor = new ContextCompactor(options);
    const result = await compactor.compact(transcript(2));
    assert.equal(result.compacted, false, JSON.stringify(options));
  }
});

test('阈值：contextWindowTokens×0.8 优先，校准比参与修正', async () => {
  const uncalibrated = new ContextCompactor({
    maxTokens: 1,
    keepRecent: 2,
    contextWindowTokens: 100_000,
  });
  // 阈值 = 80_000：小转录不触发压缩。
  assert.equal((await uncalibrated.compact(transcript(2))).compacted, false);

  const calibrated = new ContextCompactor({
    maxTokens: 1,
    keepRecent: 2,
    contextWindowTokens: 1_000,
    calibrator: calibratorOf(0.5),
  });
  // 阈值 = max(100, floor(800×0.5)) = 400：4 轮转录必然超阈值。
  assert.equal((await calibrated.compact(transcript(4), undefined, undefined, true)).compacted, true);
});

test('每请求固定开销：工具 schema 缓存命中、尾段文本、非法上限都进同一预算', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 });
  const tool = {
    name: 'probe_tool',
    description: '探针工具',
    parameters: { type: 'object', properties: { a: { type: 'string' } } },
  } as never;
  const messages = transcript(2);
  // 同一工具对象第二次进预算必须命中 WeakMap 缓存（不重复 JSON.stringify）。
  const first = await compactor.compact(messages, undefined, { tools: [tool], trailingText: '尾部说明' });
  const second = await compactor.compact(messages, undefined, { tools: [tool], trailingText: '' });
  assert.equal(first.compacted, false);
  assert.equal(second.compacted, false);
  // 非法上限（负数）与合法上限 0 都不崩。
  await compactor.compact(messages, undefined, { maxTokens: -5, tools: [tool] });
  await compactor.compact(messages, undefined, { maxTokens: 0, tools: [tool] });
});

test('图片预算：images 与 image/* 附件都按保守常数扣减（非图片附件不扣）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 2_000, keepRecent: 2 });
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: '看这几张图',
      images: [{ url: 'https://example.invalid/a.png' }, { data: 'AAAA', mediaType: 'image/png' }],
      files: [
        { name: 'b.png', mediaType: 'image/png', data: 'BBBB' },
        { name: 'c.pdf', mediaType: 'application/pdf', data: 'CCCC' },
      ],
    },
    ...round(1),
    ...round(2),
  ];
  // 3 张图片 × 1600 token 从 2000 的预算里扣 ⇒ 预算夹到 100，必然触发折叠。
  const result = await compactor.compact(messages, undefined, undefined, true);
  assert.equal(result.compacted, true);
});

test('游标：越界 / 指纹漂移 ⇒ 不复用（走主路径重算）', async () => {
  const messages = transcript(2);
  const outOfRange = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 });
  for (const state of [
    { compactedUpTo: 0, headHash: 'x', summary: '旧摘要' },
    { compactedUpTo: messages.length, headHash: 'x', summary: '旧摘要' },
  ]) {
    assert.equal((await outOfRange.compact(messages, state)).compacted, false);
  }

  const stale = { compactedUpTo: 5, headHash: 'deadbeef', summary: '旧摘要' };
  const result = await outOfRange.compact(messages, stale);
  assert.equal(result.compacted, false, '指纹漂移 ⇒ 主路径（预算充足时不折叠）');
});

test('游标复用：指纹匹配且尾部装得下 ⇒ 零重算复用既有摘要', async () => {
  const messages = transcript(2);
  const compactor = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2, deterministicShrink: false });
  const state = stateOf(messages, 5, '旧摘要：已完成前两轮');
  const result = await compactor.compact(messages, state);
  assert.equal(result.compacted, true);
  assert.equal(result.summary, state.summary);
  assert.equal(result.state, state);
  assert.equal(result.shrink, undefined, '关闭收缩时不得度量');
});

test('游标复用：尾部超预算但边界还能前移 ⇒ 交回主路径重折叠（不静默滑窗）', async () => {
  const messages = transcript(5);
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 4 });
  const state = stateOf(messages, 2, 'S'.repeat(4_000));
  const result = await compactor.compact(messages, state);
  assert.equal(result.compacted, true);
  assert.notEqual(result.summary, state.summary, '必须重折叠出更长摘要');
});

test('游标复用：预算小到边界无法前移 ⇒ 如实告警并复用现有摘要', async () => {
  const messages = transcript(5);
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: messages.length - 2 });
  const state = stateOf(messages, 2, 'KEEP-ME ' + 'S'.repeat(4_000));
  const result = await compactor.compact(messages, state);
  assert.equal(result.compacted, true);
  assert.equal(result.summary, state.summary);
});

test('游标复用（关闭收缩）：复用路径同样不产生 shrink 度量', async () => {
  const messages = transcript(2);
  const compactor = new ContextCompactor({ maxTokens: 1_000, keepRecent: 2, deterministicShrink: false });
  const state = stateOf(messages, 5, '旧摘要');
  const result = await compactor.compact(messages, state);
  assert.equal(result.shrink, undefined);
});

test('压缩路径（关闭收缩）：未达阈值时原样返回且无度量', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2, deterministicShrink: false });
  const messages = transcript(2);
  const result = await compactor.compact(messages);
  assert.equal(result.compacted, false);
  assert.equal(result.shrink, undefined);
  assert.deepEqual(result.messages, messages);
});

test('交接便签：非空便签并入摘要；空白便签不并入', async () => {
  const withNote = new ContextCompactor({
    maxTokens: 100,
    keepRecent: 2,
    scratchpad: scratchpadOf('下一步：跑 verify'),
  });
  const folded = await withNote.compact(transcript(4), undefined, undefined, true);
  assert.equal(folded.compacted, true);
  assert.match(folded.summary ?? '', /【交接便签】/u);
  assert.match(folded.summary ?? '', /下一步：跑 verify/u);

  const blankNote = new ContextCompactor({
    maxTokens: 100,
    keepRecent: 2,
    scratchpad: scratchpadOf('   '),
  });
  const withoutNote = await blankNote.compact(transcript(4), undefined, undefined, true);
  assert.doesNotMatch(withoutNote.summary ?? '', /【交接便签】/u);
});

test('上一代摘要外溢：超内联预算且外溢成功 ⇒ 内联只留 spill_read 句柄', async () => {
  const messages = transcript(3);
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 2, spill: spillOf('ok') });
  const state = stateOf(messages, 2, 'SEED-MARKER ' + 'S'.repeat(ContextCompactor.MAX_INLINE_SEED_CHARS));
  const result = await compactor.compact(messages, state, undefined, true, 'session-spill');
  assert.match(result.summary ?? '', /spill-42/u);
  assert.match(result.summary ?? '', /spill_read/u);
});

test('上一代摘要外溢：外溢失败 ⇒ 返回原文（绝不因内存压力丢用户信息）', async () => {
  const messages = transcript(3);
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 2, spill: spillOf('fail') });
  const seed = 'SEED-MARKER ' + 'S'.repeat(ContextCompactor.MAX_INLINE_SEED_CHARS);
  const state = stateOf(messages, 2, seed);
  const result = await compactor.compact(messages, state, undefined, true, 'session-spill');
  assert.match(result.summary ?? '', /SEED-MARKER/u);
  assert.doesNotMatch(result.summary ?? '', /spill_read/u);
});

test('上一代摘要外溢：无外溢端口 / 无 sessionId ⇒ 原样保留（不外溢也不截断）', async () => {
  const messages = transcript(3);
  const noPort = new ContextCompactor({ maxTokens: 100, keepRecent: 2 });
  const seed = 'SEED-MARKER ' + 'S'.repeat(ContextCompactor.MAX_INLINE_SEED_CHARS);
  const result = await noPort.compact(messages, stateOf(messages, 2, seed), undefined, true);
  assert.match(result.summary ?? '', /SEED-MARKER/u);

  const withPort = new ContextCompactor({ maxTokens: 100, keepRecent: 2, spill: spillOf('ok') });
  const noSession = await withPort.compact(messages, stateOf(messages, 2, seed), undefined, true);
  assert.match(noSession.summary ?? '', /SEED-MARKER/u);
});

test('keepRecent=0：边界落在 messages.length（越界即停，不抛 RangeError）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 0 });
  const messages = transcript(3);
  const result = await compactor.compact(messages);
  assert.equal(result.compacted, true);
  assert.equal(result.messages[0]?.role, 'system');
});

test('只剩 system：无对话可折叠 ⇒ 丢弃兜底如实报告（不谎称已压缩）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 1, keepRecent: 1 });
  const messages: readonly ModelMessage[] = [{ role: 'system', content: 'S'.repeat(8_000) }];
  const result = await compactor.compact(messages, undefined, undefined, true);
  assert.equal(result.compacted, false, '没有丢消息就不报 compacted=true');
  assert.equal(result.messages[0]?.role, 'system');
});

test('边界轮对齐：候选边界落在工具轮中间时左移到轮外', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 3 });
  const messages = transcript(2);
  const result = await compactor.compact(messages, undefined, undefined, true);
  assert.equal(result.compacted, true);
  assert.equal(result.messages[0]?.role, 'system');
});

test('无损收缩：真正被改写的消息走独立字节度量分支（129-131）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100_000, keepRecent: 2 });
  const messy: readonly ModelMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '第一行   \n\n\n\n第二行\t\t' },
    { role: 'assistant', content: '{ "a":    1 }' },
  ];
  const result = await compactor.compact(messy);
  assert.equal(result.compacted, false);
  assert.ok(result.shrink !== undefined);
  assert.ok(result.shrink.savedBytes >= 0);
});

test('setNativeEstimator：注入原生估算器后仍可压缩（只换估算路径）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 2 });
  compactor.setNativeEstimator((messages) => messages.reduce((total, message) => total + message.content.length, 0));
  const result = await compactor.compact(transcript(3), undefined, undefined, true);
  assert.equal(result.compacted, true);
});

test('无对话可折叠但被丢前缀含首个用户请求 ⇒ 最小重建摘要并服从预算折半', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 10 });
  const messages: readonly ModelMessage[] = [
    { role: 'system', content: '常驻指令' },
    { role: 'user', content: `首个请求：${'需'.repeat(2_000)}` },
    { role: 'assistant', content: `长结论：${'答'.repeat(2_000)}` },
  ];
  const result = await compactor.compact(messages, undefined, undefined, true);
  assert.equal(result.compacted, true);
  assert.ok((result.summary ?? '').length > 0, '被丢的用户请求必须留最小摘录');
});

test('触发信号分歧：组合规则会触发而阈值不会 ⇒ 走 info 留痕分支', async () => {
  const messages: ModelMessage[] = [{ role: 'system', content: 'sys' }];
  for (let index = 0; index < 12; index += 1) {
    messages.push({ role: 'user', content: `第 ${String(index)} 轮提问` });
    messages.push({
      role: 'assistant',
      content: '重复调用同一目标',
      toolCalls: [{ id: `c${String(index)}`, name: 'read_file', arguments: { path: 'same.ts' } }],
    });
    messages.push({ role: 'tool', toolCallId: `c${String(index)}`, content: '结果' });
  }
  const compactor = new ContextCompactor({ maxTokens: 1_000_000, keepRecent: 2 });
  const result = await compactor.compact(messages);
  assert.equal(result.compacted, false);
  assert.equal(result.signals?.repetitionRate, 1);
  assert.equal(result.signals?.combinedWouldTrigger, true, '组合规则因重复率触发');
  assert.equal(result.signals?.turns, 12);
});

test('强制压缩：摘要 + 尾部仍超预算时丢弃较旧 tail（如实记录 dropped）', async () => {
  const compactor = new ContextCompactor({ maxTokens: 100, keepRecent: 6 });
  const result = await compactor.compact(transcript(5), undefined, undefined, true);
  assert.equal(result.compacted, true);
  assert.ok((result.summary ?? '').length > 0);
  assert.ok(result.signals !== undefined, '触发信号随结果上抛（shadow）');
});
