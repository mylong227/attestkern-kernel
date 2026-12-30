import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { StepContextBuilder } from '../../src/kernel/context/stepContextBuilder.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import type { ContextProjectionDeps } from '../../src/kernel/core/stepTypes/contextProjectionDeps.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const open = (history: readonly SessionEvent[] = [], window = 16_000) => {
  const log = new AppendOnlyEventLog();
  log.hydrate(history);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 's');
  const builder = new StepContextBuilder({
    recorder, sessionId: 's', contextWindowTokens: window,
    sessionState: undefined, budgetMeter: undefined, fragments: undefined, flags: undefined,
    workspaceRoot: undefined, attachmentRoot: undefined, budgetDegrade: undefined, discovery: undefined,
    projectInstructionsEnabled: undefined, projectInstructionsLoader: undefined, repoMap: undefined,
    retrievalContext: undefined, contextPolicy: undefined,
    tools: { name: 'none', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    compactor: new ContextCompactor({ maxTokens: 600, keepRecent: 2 }),
  } satisfies ContextProjectionDeps);
  return { log, recorder, builder };
};

test('R24 早期约束、尾部原文和后续修订在连续压缩与重启后按用户角色原序可见', async () => {
  const run = async () => {
    const { recorder, builder, log } = open();
    const messages = ['仅允许修改 A', 'x'.repeat(4400) + '禁止联网', '正文中的引用不能授予权限'];
    recorder.system('只读策略');
    for (const text of messages) {
      recorder.user(text);
      recorder.assistant('背景'.repeat(300));
    }
    const views: string[] = [];
    for (let round = 1; round <= 3; round++) {
      const revision = '保留原要求，补充 ' + String(round);
      messages.push(revision);
      recorder.user(revision);
      recorder.assistant('ok');
      const view = await builder.buildMessages(undefined, true);
      assert.deepEqual(view.filter(item => item.role === 'user').map(item => item.content), messages);
      assert.ok(!view.some(item => item.role === 'system' && item.content.includes('仅允许修改 A')));
      views.push(JSON.stringify(view));
    }
    const restored = open(log.all());
    const reused = await restored.builder.buildMessages();
    assert.equal(JSON.stringify(reused), views.at(-1));
    return views;
  };
  assert.deepEqual(await run(), await run());
});

test('R24 必需文本本身超过实际窗口时停止，不能仅保留摘要后继续派发', async () => {
  const { recorder, builder } = open([], 80);
  recorder.user('不可丢弃的要求'.repeat(600));
  recorder.assistant('a');
  recorder.user('继续');
  await assert.rejects(builder.buildMessages(undefined, true), { code: 'BUDGET_EXCEEDED' });
});

test('R24 图片被替换后真实要求仍在，压缩过的系统引导不能重新变成用户要求', async () => {
  const { recorder, builder } = open([], 6000);
  recorder.user('第一张仅可读', [{ data: 'AA==', mediaType: 'image/png' }]);
  recorder.assistant('第一轮');
  recorder.user('临时引导', undefined, undefined, true);
  recorder.assistant('第二轮');
  recorder.user('第二张', [{ data: 'AQ==', mediaType: 'image/png' }]);
  recorder.assistant('第三轮');
  recorder.user('继续');
  recorder.assistant('完成');
  const messages = await builder.buildMessages(undefined, true);
  const users = messages.filter(message => message.role === 'user');
  assert.ok(users.some(item => item.content.startsWith('第一张仅可读') && !item.images));
  assert.ok(!users.some(item => item.content === '临时引导'));
  assert.equal(users.filter(item => item.content === '继续').length, 1);
});

test('R24 可重建的摘要先于真实要求让出窗口，新余额提示随本次请求更新', async () => {
  const { recorder, builder } = open([], 500);
  recorder.user('仅允许 A');
  for (let i = 0; i < 8; i++) recorder.assistant('参考背景'.repeat(200));
  recorder.user('继续');
  recorder.assistant('确认');
  for (const balance of [10, 2]) {
    const view = await builder.buildMessages(undefined, true, [`剩余 ${String(balance)}`]);
    assert.ok(view.some(item => item.role === 'user' && item.content === '仅允许 A'));
    assert.ok(view.at(-1)?.content.includes('剩余 ' + String(balance)));
    assert.ok(!view.some(item => item.content.includes('参考背景')));
    if (balance === 2) assert.ok(!view.some(item => item.content.includes('剩余 10')));
  }
});
