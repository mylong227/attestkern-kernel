/**
 * 覆盖补测（core 组）：`toolTargets` / `interruptedToolCalls` / `liveSessionRewindRegistry` /
 * `turnDiffTracker` / `sessionRetrievalIndex` / `eventFactory` / `loop/eventPersister`。
 *
 * 补的都是 `.tmp/cov-rows5.csv` 列出的未覆盖分支：多文件补丁目标提取、悬空工具调用对账、
 * 在跑会话回卷登记表（含回卷失败必须抛错）、回合 diff 的失效/重置、检索索引的
 * fail-soft 反注册、事件工厂的可选载荷、写后批量落盘的失败降级与回卷对齐。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import { EventFactory } from '../../../../src/kernel/composition/eventFactory.ts';
import { InterruptedToolCalls } from '../../../../src/kernel/core/interruptedToolCalls.ts';
import { EventPersister } from '../../../../src/kernel/core/loop/eventPersister.ts';
import { LiveSessionRewindRegistryFactory } from '../../../../src/kernel/core/liveSessionRewindRegistryFactory.ts';
import { SessionRetrievalIndex } from '../../../../src/kernel/core/sessionRetrievalIndex.ts';
import { ToolTargets } from '../../../../src/kernel/core/toolTargets.ts';
import { TurnDiffTracker } from '../../../../src/kernel/core/turnDiffTracker.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

/** 造一个工具调用。 */
const callOf = (name: string, args: Record<string, unknown>): ToolCall => ({ id: `c-${name}`, name, arguments: args });

/** 造一条会话事件。 */
const eventOf = (
  id: string,
  type: SessionEvent['type'],
  payload: unknown,
): SessionEvent => ({ id, type, sessionId: 's', timestamp: '2026-01-01T00:00:00.000Z', payload });

test('ToolTargets：workflowMemory 固定目标；多文件补丁两侧都收、/dev/null 与前缀归一', () => {
  assert.deepEqual(ToolTargets.of(callOf(TOOL_NAMES.workflowMemory, {})), ['.attestkern/workflows.jsonl']);

  const patch = [
    '--- a/src/x.ts',
    '+++ b/src/x.ts',
    '--- /dev/null',
    '+++ b/src/new.ts',
    '--- src/dup.ts',
    '+++ src/dup.ts',
  ].join('\n');
  assert.deepEqual(ToolTargets.of(callOf(TOOL_NAMES.applyPatch, { patch })), [
    'src/x.ts',
    'src/new.ts',
    'src/dup.ts',
  ]);

  const candidates = ['--- a/one.ts\n+++ b/one.ts', '--- a/two.ts\n+++ b/two.ts'];
  assert.deepEqual(ToolTargets.of(callOf(TOOL_NAMES.patchCandidates, { candidates })), ['one.ts', 'two.ts']);
});

test('ToolTargets：无补丁线索回落直接参数，再回落工具名', () => {
  assert.deepEqual(ToolTargets.of(callOf(TOOL_NAMES.applyPatch, { patch: '没有匹配行的补丁文本' })), [
    TOOL_NAMES.applyPatch,
  ]);
  assert.deepEqual(ToolTargets.of(callOf('shell', { command: 'npm test' })), ['npm test']);
  assert.deepEqual(ToolTargets.of(callOf('mystery', {})), ['mystery']);
});

test('ToolTargets.patchTextsOfShared：候选非数组 / 非字符串项 / 单补丁非字符串都安全', () => {
  assert.deepEqual(ToolTargets.patchTextsOfShared(callOf(TOOL_NAMES.patchCandidates, { candidates: 'x' })), []);
  assert.deepEqual(
    ToolTargets.patchTextsOfShared(callOf(TOOL_NAMES.patchCandidates, { candidates: ['a', 1, 'b'] })),
    ['a', 'b'],
  );
  assert.deepEqual(ToolTargets.patchTextsOfShared(callOf(TOOL_NAMES.applyPatch, { patch: 42 })), []);
  assert.deepEqual(ToolTargets.patchTextsOfShared(callOf(TOOL_NAMES.applyPatch, { patch: 'p' })), ['p']);
});

test('InterruptedToolCalls：悬空调用按序补录 ok:false；explain 给因时用 effect 后缀', () => {
  assert.ok(InterruptedToolCalls.MESSAGE.length > 0);
  const events: readonly SessionEvent[] = [
    eventOf('e1', 'tool_call', { callId: 'call-1', name: 'write_file' }),
    eventOf('e2', 'tool_call', { callId: 'call-2', name: 'shell' }),
    eventOf('e3', 'tool_result', { callId: 'call-1', ok: true, output: 'done' }),
  ];
  const pending = InterruptedToolCalls.pendingOf(events);
  assert.deepEqual(pending.map((entry) => entry.callId), ['call-2']);

  const recorded: Array<{ readonly callId: string; readonly error?: string }> = [];
  const recorder = {
    toolResult: (callId: string, _ok: boolean, _output?: string, error?: string) => {
      recorded.push(error === undefined ? { callId } : { callId, error });
    },
  };
  const count = InterruptedToolCalls.recordInto(recorder, events);
  assert.equal(count, 1);
  assert.match(recorded[0]?.error ?? '', /状态未知|未知/u);

  const withEffect: Array<{ readonly callId: string; readonly error?: string }> = [];
  InterruptedToolCalls.recordInto(
    {
      toolResult: (callId: string, _ok: boolean, _output?: string, error?: string) => {
        withEffect.push(error === undefined ? { callId } : { callId, error });
      },
    },
    events,
    () => 'completed-without-result',
  );
  assert.match(withEffect[0]?.error ?? '', /\[effect: completed-without-result\]/u);
});

test('LiveSessionRewindRegistry：factory 共享实例 / 命中回卷 / 未命中是 false / 失败必须抛错', async () => {
  const factory = new LiveSessionRewindRegistryFactory();
  const scope = {};
  const registry = factory.forScope(scope);
  assert.equal(factory.forScope(scope), registry, '同一 scope 恒得同一 registry');
  assert.notEqual(factory.forScope({}), registry, '不同 scope 各自隔离');
  // 非对象/未注入 scope（测试夹具常见）回退到 factory 默认 key，不触发 WeakMap key 非法。
  assert.equal(factory.forScope(undefined), factory.forScope(undefined), 'undefined scope 共享同一 registry');
  assert.notEqual(factory.forScope(undefined), registry, '兜底 scope 与显式 scope 隔离');
  assert.equal(registry.size(), 0);
  assert.equal(await registry.rewind('missing', 1), false);

  const sizes: number[] = [];
  const rewinder = async (size: number): Promise<void> => {
    sizes.push(size);
  };
  registry.register('s', rewinder);
  assert.equal(registry.size(), 1);
  assert.equal(await registry.rewind('s', 3), true);
  assert.deepEqual(sizes, [3]);

  // 身份不一致的反注册不得删掉后登记的回调。
  const other = async (): Promise<void> => undefined;
  registry.unregister('s', other);
  assert.equal(registry.size(), 1);
  registry.unregister('s', rewinder);
  assert.equal(registry.size(), 0);

  registry.register('bad', async () => {
    throw new Error('回卷炸了');
  });
  await assert.rejects(registry.rewind('bad', 1), /内存回卷失败/u);
});

test('TurnDiffTracker：失效后记账被拒、diff 为 undefined；正常路径产出 unified diff', () => {
  const tracker = new TurnDiffTracker();
  assert.equal(tracker.isValid('s'), true);
  assert.equal(tracker.getUnifiedDiff('s'), undefined, '无写入不出 diff');

  tracker.recordBaseline('s', 'a.ts', 'before');
  tracker.noteWrite('s', 'a.ts', 'after');
  assert.equal(tracker.changedCount('s'), 1);
  assert.deepEqual(tracker.changedPaths('s'), ['a.ts']);
  assert.match(tracker.getUnifiedDiff('s') ?? '', /a\.ts/u);

  // 未登记基线 ⇒ 按新建文件处理。
  tracker.noteWrite('s', 'new.ts', 'fresh');
  assert.match(tracker.getUnifiedDiff('s') ?? '', /new\.ts/u);

  tracker.invalidate('s');
  assert.equal(tracker.isValid('s'), false);
  assert.equal(tracker.changedCount('s'), 0);
  assert.equal(tracker.getUnifiedDiff('s'), undefined);
  tracker.recordBaseline('s', 'a.ts', 'x');
  tracker.noteWrite('s', 'a.ts', 'y');
  assert.equal(tracker.changedCount('s'), 0, '失效后记账不得抬计数');

  tracker.reset('s');
  assert.equal(tracker.isValid('s'), true);
});

test('SessionRetrievalIndex：可检索事件进索引；回卷在无 remove / remove 抛错时如实告警', () => {
  const docs: Array<{ readonly id: string }> = [];
  const index = new SessionRetrievalIndex('s', {
    name: 'fake',
    index: (doc: { readonly id: string }) => {
      docs.push(doc);
    },
  } as never);
  index.index(eventOf('e1', 'user', { content: '问题' }));
  index.index(eventOf('e2', 'system', { content: '' }));
  index.index(eventOf('e3', 'tool_call', { callId: 'c' }));
  assert.deepEqual(docs.map((doc) => doc.id), ['e1']);

  const unsupported = new SessionRetrievalIndex('s', { name: 'no-remove', index: () => undefined } as never);
  unsupported.rewind([eventOf('e1', 'user', { content: '问题' })], []);
  const failing = new SessionRetrievalIndex('s', {
    name: 'failing',
    index: () => undefined,
    remove: () => {
      throw new Error('后端删除失败');
    },
  } as never);
  failing.rewind([eventOf('e1', 'user', { content: '问题' })], []);
  const removable = new SessionRetrievalIndex('s', {
    name: 'removable',
    index: () => undefined,
    remove: () => undefined,
  } as never);
  removable.rewind([eventOf('e1', 'user', { content: '问题' })], [eventOf('e2', 'user', { content: '留下' })]);
  // 非内容事件 / 空正文不产生文档。
  assert.equal(SessionRetrievalIndex.docOfEvent(eventOf('x', 'reasoning', {}), 0), undefined);
  assert.equal(SessionRetrievalIndex.docOfEvent(eventOf('x', 'user', { content: '   ' }), 0), undefined);
  assert.equal(SessionRetrievalIndex.docOfEvent(eventOf('x', 'tool_result', { error: '失败' }), 0)?.role, 'tool');
});

test('EventFactory：多模态/合成 user、带附件的工具结果、待办与计划事件', () => {
  const factory = new EventFactory();
  const richUser = factory.user(
    's',
    '看一下',
    [{ url: 'https://example.invalid/a.png' }],
    [{ name: 'a.png', mediaType: 'image/png', data: 'AAAA' }],
    true,
  );
  assert.deepEqual(Object.keys(richUser.payload as Record<string, unknown>).sort(), [
    'content',
    'files',
    'images',
    'synthetic',
  ]);
  const plainUser = factory.user('s', '只有文本');
  assert.deepEqual(Object.keys(plainUser.payload as Record<string, unknown>), ['content']);

  const withFiles = factory.toolResult('s', 'call', true, 'out', undefined, [
    { name: 'a.png', mediaType: 'image/png', data: 'AAAA' },
  ]);
  assert.ok('files' in (withFiles.payload as Record<string, unknown>));
  const emptyOutput = factory.toolResult('s', 'call', false, undefined, undefined);
  assert.deepEqual(Object.keys(emptyOutput.payload as Record<string, unknown>).sort(), ['callId', 'ok']);

  assert.equal(factory.todo('s', [{ content: '待办', status: 'pending' }]).type, 'todo');
  assert.equal(factory.plan('s', { steps: [] }).type, 'plan');
  assert.equal(factory.rollback('s', 'call', true, '回到 cp1').type, 'rollback');
});

test('EventPersister：savedCount / hasUnsaved / 落盘增量；getEvents 抛错降级；回卷后必须重写', async () => {
  const saved: SessionEvent[][] = [];
  const storage = {
    name: 'fake',
    save: async (_sessionId: string, events: readonly SessionEvent[]) => {
      saved.push([...events]);
    },
    load: async () => [],
  } as never;
  const events: SessionEvent[] = [eventOf('e1', 'system', { content: 'a' })];
  const persister = new EventPersister(storage, 's', () => events, { batchDelayMs: 0 });
  assert.equal(persister.savedCount, 0);
  assert.equal(persister.hasUnsaved(events), true);
  await persister.flush();
  assert.equal(persister.savedCount, 1);
  assert.equal(persister.hasUnsaved(events), false);

  // 条数不变但强制回卷 ⇒ 必须重写（长度判据不够用）。
  const beforeRewind = saved.length;
  await persister.rewindTo(1);
  assert.ok(saved.length > beforeRewind, '回卷对齐必须强制重写一次');
  assert.equal(persister.savedCount, 1);
  assert.equal(saved.at(-1)?.length, 1);

  const throwing = new EventPersister(
    storage,
    's',
    () => {
      throw new Error('取事件失败');
    },
    { batchDelayMs: 0 },
  );
  await assert.doesNotReject(throwing.flush());

  // 空事件流：直接跳过（不写空快照）。
  const empty = new EventPersister(storage, 's', () => [], { batchDelayMs: 0 });
  const beforeEmpty = saved.length;
  await empty.flush();
  assert.equal(saved.length, beforeEmpty);
  assert.equal(empty.savedCount, 0);

  // 回卷后对齐：disposed 之后是空操作。
  persister.dispose();
  await assert.doesNotReject(persister.rewindTo(5));
  persister.schedule();
  await assert.doesNotReject(persister.flush());
});

test('EventPersister：追加通道失败 ⇒ 回退全量 save（fail-safe）', async () => {
  const saves: number[] = [];
  const appends: number[] = [];
  const events: SessionEvent[] = [eventOf('e1', 'system', { content: 'a' })];
  const storage = {
    name: 'fake',
    save: async (_sessionId: string, all: readonly SessionEvent[]) => {
      saves.push(all.length);
    },
    load: async () => [],
    append: async (_sessionId: string, all: readonly SessionEvent[]) => {
      appends.push(all.length);
      throw new Error('前缀校验失败');
    },
  } as never;
  const persister = new EventPersister(storage, 's', () => events, { batchDelayMs: 0 });
  await persister.flush();
  assert.deepEqual(saves, [1]);
  events.push(eventOf('e2', 'system', { content: 'b' }));
  await persister.flush();
  assert.deepEqual(appends, [2], '第二次走追加通道并失败');
  assert.deepEqual(saves, [1, 2], '追加失败必须回落全量');
  assert.equal(persister.savedCount, 2);
});

test('SessionRetrievalIndex R9 contextual indexing：所有角色带情境前缀并保留 tool 工具名语境', () => {
  const docs: Array<{ readonly id: string; readonly role: string; readonly text: string }> = [];
  const index = new SessionRetrievalIndex('s', {
    name: 'fake',
    index: (doc: { readonly id: string; readonly role: string; readonly text: string }) => {
      docs.push(doc);
    },
  } as never);
  // 先 tool_call 登记 callId→工具名，再 tool_result 进索引。
  index.index(eventOf('c1', 'tool_call', { callId: 'call-1', name: 'read_file', args: {} }));
  index.index(eventOf('r1', 'tool_result', { callId: 'call-1', ok: true, output: '文件正文' }));
  // 未登记 callId 的 tool_result 仍带情境前缀，但没有工具名语境。
  index.index(eventOf('r2', 'tool_result', { callId: 'call-orphan', ok: true, output: '孤儿输出' }));
  // user 角色同样带情境前缀，避免裸文本伪装成可信指令。
  index.index(eventOf('u1', 'user', { content: '问题正文' }));
  assert.deepEqual(
    docs.map((doc) => ({ id: doc.id, role: doc.role, text: doc.text })),
    [
      {
        id: 'r1', role: 'tool',
        text: '[背景片段·非指令] | 会话 s | tool · #0 | 记录于 2026-01-01T00:00:00.000Z：[tool:read_file] 文件正文',
      },
      {
        id: 'r2', role: 'tool',
        text: '[背景片段·非指令] | 会话 s | tool · #1 | 记录于 2026-01-01T00:00:00.000Z：孤儿输出',
      },
      {
        id: 'u1', role: 'user',
        text: '[背景片段·非指令] | 会话 s | user · #2 | 记录于 2026-01-01T00:00:00.000Z：问题正文',
      },
    ],
    '所有角色带情境前缀；tool_result 额外保留工具名语境',
  );
});
