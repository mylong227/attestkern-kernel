/**
 * wave7 / cov-x：`StepContextBuilder` 残余分支（压缩游标去重 / 工具目录绑定 / monotonic 空意图）。
 *
 * 装配与既存单测同口径：内存事件日志 + 静默事件端口；压缩器用**内存桩**返回状态对象，
 * 不调用真实摘要模型、不读工作区。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CompactionState } from '../../../../src/contracts/ports/context/compactionState.ts';
import type { ContextProjectionDeps } from '../../../../src/kernel/core/stepTypes/contextProjectionDeps.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolDiscoveryPort } from '../../../../src/contracts/ports/tool/toolDiscoveryPort.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepContextBuilder } from '../../../../src/kernel/context/stepContextBuilder.ts';
import { ToolDiscovery } from '../../../../src/kernel/search/toolDiscovery.ts';
import { CompactionStateCodec } from '../../../../src/kernel/context/compaction/compactionStateCodec.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';

const toolOf = (name: string): ToolDefinition => ({
  name,
  description: `${name} 描述`,
  parameters: { type: 'object', properties: {} },
});

const depsOf = (tools: ToolPort, extra: Partial<ContextProjectionDeps> = {}): ContextProjectionDeps => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-cov-x');
  return {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools,
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess-cov-x',
    ...extra,
  } as unknown as ContextProjectionDeps;
};

test('StepContextBuilder：工具目录不可查时保留已发现工具（能核对才绑定，不能核对不丢能力）', () => {
  const tools = {
    name: 'list-direct-only',
    listDirect: () => [toolOf('direct_tool')],
    execute: async (call: { id: string }) => ({ callId: call.id, ok: true }),
  } as unknown as ToolPort;
  const discovery = {
    list: () => [toolOf('discovered_tool')],
    remember: () => undefined,
    clear: () => undefined,
  } as unknown as ToolDiscoveryPort;
  const builder = new StepContextBuilder(depsOf(tools, { discovery }));
  const names = builder.effectiveTools().map((tool) => tool.name);
  assert.deepEqual(names.sort(), ['direct_tool', 'discovered_tool']);
});

test('StepContextBuilder：超出预算的工具延后加载，重新发现时只使用当前目录里的定义', () => {
  const current = { ...toolOf('z_large'), description: 'x'.repeat(100_000) };
  const direct = [toolOf('a_small'), current];
  const tools: ToolPort = {
    name: 'tools', list: () => direct,
    execute: async (call) => ({ callId: call.id, ok: true }),
  };
  const discovery = new ToolDiscovery();
  const builder = new StepContextBuilder(depsOf(tools, { discovery }));
  assert.deepEqual(builder.effectiveTools().map((tool) => tool.name), ['a_small']);
  discovery.add([toolOf('z_large'), toolOf('removed')]);
  const visible = builder.effectiveTools();
  assert.deepEqual(visible.map((tool) => tool.name), ['a_small', 'z_large']);
  assert.equal(visible[1], current);
});

test('StepContextBuilder：monotonic 模式遇到无真实意图的回合保持稳定集不变', () => {
  const previous = process.env['ATTESTKERN_TOOL_EXPOSURE'];
  process.env['ATTESTKERN_TOOL_EXPOSURE'] = 'monotonic';
  try {
    const tools = {
      name: 'monotonic-tools',
      list: () => [toolOf('direct_tool')],
      execute: async (call: { id: string }) => ({ callId: call.id, ok: true }),
    } as unknown as ToolPort;
    const builder = new StepContextBuilder(depsOf(tools));
    assert.deepEqual(builder.effectiveTools().map((tool) => tool.name), ['direct_tool']);
  } finally {
    if (previous === undefined) delete process.env['ATTESTKERN_TOOL_EXPOSURE'];
    else process.env['ATTESTKERN_TOOL_EXPOSURE'] = previous;
  }
});

test('StepContextBuilder：压缩游标从事件日志恢复；状态内容未变时不重复写回', async () => {
  const state: CompactionState = { compactedUpTo: 1, headHash: 'cov-x-hash', summary: '摘要正文' };
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-cov-x');
  recorder.system(CompactionStateCodec.encode(state));
  // 压缩器返回的用户消息必须来自历史，不能凭空添加一个新请求。
  recorder.user('最近一条');
  let compactCalls = 0;
  const compactor = {
    compact: async () => {
      compactCalls += 1;
      return {
        state: { ...state },
        compacted: true,
        messages: [{ role: 'user', content: '最近一条' }],
      };
    },
  } as unknown as NonNullable<ContextProjectionDeps['compactor']>;
  const tools = {
    name: 'empty-tools',
    list: () => [],
    execute: async (call: { id: string }) => ({ callId: call.id, ok: true }),
  } as unknown as ToolPort;
  const builder = new StepContextBuilder(depsOf(tools, { compactor, recorder }));
  await builder.buildMessages();
  const eventsAfterFirst = recorder.allEvents().length;
  await builder.buildMessages();
  assert.equal(compactCalls, 2);
  assert.equal(
    recorder.allEvents().length,
    eventsAfterFirst,
    '同一内容的压缩状态不重复写回（避免逐步骤增摘要副本）',
  );
});
