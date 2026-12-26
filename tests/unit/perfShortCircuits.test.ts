/**
 * 单元测试：每步序列化短路（M8-P1，调研底稿 history/RESEARCH-2026-11.md）。
 *
 * 三处「稳态重复劳动」的行为契约——观测量是 JSON.stringify / 游标编码器的调用计数
 * （契约是「命中路径不做重复工作」，不是内部缓存结构），外加被短路/缓存的语义边界：
 *  - 压缩游标：快路径复用同一 state 对象时零编码、不重复写回；
 *  - 前缀指纹：命中时零 toolCalls 重序列化；替换数组引用仍被指纹比对检出；
 *  - 工具 schema：身份缓存命中零重序列化；undefined/null 与 `JSON.stringify(p ?? {})` 逐位一致。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepContextBuilder } from '../../src/kernel/context/stepContextBuilder.ts';
import { ToolExposurePlanner } from '../../src/kernel/core/toolExposurePlanner.ts';
import type { ContextProjectionDeps } from '../../src/kernel/core/stepTypes/contextProjectionDeps.ts';
import type { SessionEvent } from '../../src/index.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { CompactionStateCodec } from '../../src/kernel/context/compaction/compactionStateCodec.ts';
import { SilentEventPort } from '../../src/index.ts';
import type { ModelMessage } from '../../src/index.ts';

/** 压缩快路径的替身：恒返回同一个 state 对象（tryReuseState 的稳态形态）。 */
const SHARED_STATE = { compactedUpTo: 3, headHash: 'abc123', summary: '折叠摘要' };
const fakeCompactor = {
  compact: async () => ({ messages: [], compacted: false, state: SHARED_STATE }),
} as unknown as ContextCompactor;

/** 最小可用装配：真实事件日志 + 记录器（workspaceRoot 不给 ⇒ 无指令/repo-map 副作用）。 */
const makeBuilder = (events: readonly SessionEvent[]): { builder: StepContextBuilder; log: AppendOnlyEventLog } => {
  const log = new AppendOnlyEventLog();
  log.hydrate(events);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess');
  const deps = {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools: { name: 'fake-tools', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess',
    compactor: fakeCompactor,
  } as unknown as ContextProjectionDeps;
  return { builder: new StepContextBuilder(deps), log };
}

test('m8-serialization-shortcircuit: 游标复用（同一 state 对象）零编码、不重复写回', async () => {
  const { builder, log } = makeBuilder([]);
  const encodeSpy = vi.spyOn(CompactionStateCodec, 'encode');
  await builder.buildMessages();
  assert.equal(encodeSpy.mock.calls.length, 1); // 首次写回：恰好一次编码
  await builder.buildMessages();
  assert.equal(encodeSpy.mock.calls.length, 1); // 复用路径：零编码（旧实现每步再编两份全文摘要）
  encodeSpy.mockRestore();
  const cursors = log
    .all()
    .filter(
      (e) =>
        e.type === 'system' &&
        typeof (e.payload as { content?: string }).content === 'string' &&
        (e.payload as { content: string }).content.startsWith('ATTESTKERN_COMPACTION_V1'),
    );
  assert.equal(cursors.length, 1); // 只写回一次，不逐步骤增
});

test('m8-serialization-shortcircuit: 前缀指纹稳态命中零 toolCalls 重序列化；替换引用仍被检出', () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: '问题' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } }],
    },
    { role: 'tool', content: '结果', toolCallId: 'c1' },
  ];
  const codec = new CompactionStateCodec();
  const first = codec.headFingerprint(messages); // 预热：填充两级身份缓存
  const spy = vi.spyOn(JSON, 'stringify');
  try {
    assert.equal(codec.headFingerprint(messages), first);
    assert.equal(spy.mock.calls.length, 0);
    assert.equal(new CompactionStateCodec().headFingerprint(messages), first);
    assert.equal(spy.mock.calls.length, 1, '新实例独立读取工具参数');
  } finally {
    spy.mockRestore();
  }
  // 语义边界：替换数组引用（新对象）必须被检出——指纹必须变化。
  messages[1] = {
    role: 'assistant',
    content: '',
    toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'b.ts' } }],
  };
  assert.notEqual(codec.headFingerprint(messages), first);
});

test('m8-serialization-shortcircuit: 工具 schema 身份缓存命中零重序列化；undefined/null 语义逐位一致', () => {
  const parameters = { type: 'object', properties: { path: { type: 'string' } } };
  const first = ToolExposurePlanner.schemaTextOf(parameters); // 预热
  const spy = vi.spyOn(JSON, 'stringify');
  assert.equal(ToolExposurePlanner.schemaTextOf(parameters), first);
  assert.equal(spy.mock.calls.length, 0); // 命中路径零序列化
  spy.mockRestore();
  // 语义与 `JSON.stringify(parameters ?? {})` 逐位一致（fail-closed：不静默改协议文本）。
  assert.equal(ToolExposurePlanner.schemaTextOf(undefined), '{}');
  assert.equal(ToolExposurePlanner.schemaTextOf(null), 'null');
});
