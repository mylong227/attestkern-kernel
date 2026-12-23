/**
 * 上下文组装 × 检索供给判据（M60）：off 档字节级不变、on 档唯一尾消息不变量、
 * 片段顺序稳定、审计事件落日志但不进模型上下文（投影剔除）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepContextBuilder } from '../../src/kernel/context/stepContextBuilder.ts';
import type { ContextProjectionDeps } from '../../src/kernel/core/stepTypes/contextProjectionDeps.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { RetrievalHit } from '../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../src/contracts/ports/retrieval/retrievalPort.ts';
import { RETRIEVAL_SUPPLY_MARKER } from '../../src/contracts/ports/context/retrievalContextPort.ts';
import { RetrievalContextSupply } from '../../src/kernel/context/retrievalContextSupply.ts';
import { RepoMapInjector } from '../../src/kernel/context/repoMapInjector.ts';
import { RetrievalSupplyFormat } from '../../src/kernel/core/turn/retrievalSupplyFormat.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';

/** 事件构造器（payload 形状与投影侧一致）。 */
const userEvent = (content: string): SessionEvent =>
  ({
    id: `e-${content.slice(0, 4)}`,
    ts: '2026-11-14T00:00:00.000Z',
    type: 'user',
    payload: { content },
  }) as unknown as SessionEvent;

/** 命中构造器。 */
const hit = (id: string, score: number, text: string): RetrievalHit => ({
  doc: { id, sessionId: 'sess', seq: 1, role: 'user', text, ts: '2026-11-14T00:00:00.000Z' },
  score,
});

/** 可编程检索后端替身（尊重 limit；得分降序，模拟真实后端排序契约）。 */
const fakeRetrieval = (hits: readonly RetrievalHit[]): RetrievalPort =>
  ({
    name: 'fake',
    index: () => {},
    search: (_query: string, limit: number) =>
      [...hits].sort((a, b) => b.score - a.score).slice(0, limit),
  }) as unknown as RetrievalPort;

/** 最小可用装配（workspaceRoot 不给 ⇒ 无指令/repo-map 副作用；供给按需注入）。 */
const makeBuilder = (
  events: readonly SessionEvent[],
  retrieval: RetrievalPort | undefined,
): { builder: StepContextBuilder; log: AppendOnlyEventLog } => {
  const log = new AppendOnlyEventLog();
  log.hydrate(events);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess');
  const supply =
    retrieval === undefined
      ? undefined
      : new RetrievalContextSupply({
          retrieval,
          policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'off' },
          estimatorOf: (text) => Math.ceil(text.length / 4),
          audit: (report) => recorder.system(RetrievalSupplyFormat.encodeReport(report)),
        });
  const deps = {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools: { name: 'fake-tools', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess',
    ...(supply !== undefined ? { retrievalContext: supply } : {}),
  } as unknown as ContextProjectionDeps;
  return { builder: new StepContextBuilder(deps), log };
};

test('m60-retrieval-context: off 档字节级不变——deps 缺省（undefined）与 on-but-empty 前缀一致', async () => {
  const events = [userEvent('任务甲')];
  const off = await makeBuilder(events, undefined).builder.buildMessages();
  const empty = await makeBuilder(events, fakeRetrieval([])).builder.buildMessages();
  // 无命中 ⇒ renderTail null ⇒ 尾消息不追加 ⇒ 与 off 逐字节一致。
  assert.deepEqual(empty, off);
  assert.equal(off.filter((m) => m.role === 'system').length, 0);
});

test('m60-retrieval-context: on 档唯一尾消息——前缀不变、片段并入单条 system 尾消息', async () => {
  const events = [userEvent('任务甲')];
  const off = await makeBuilder(events, undefined).builder.buildMessages();
  const on = await makeBuilder(events, fakeRetrieval([hit('d1', 0.9, '正常的会话历史片段')]))
    .builder.buildMessages();
  // 前缀字节级不变：on 去掉尾消息后与 off 全等（前缀缓存不变量的机检锚点）。
  assert.deepEqual(on.slice(0, on.length - 1), off);
  const tail = on[on.length - 1];
  assert.equal(tail?.role, 'system');
  assert.ok(tail !== undefined && typeof tail.content === 'string');
  assert.ok(tail.content.includes('正常的会话历史片段'));
  // 片段顺序稳定：得分序透传（d1 在 d2 之前）。
  const onTwo = await makeBuilder(
    events,
    fakeRetrieval([hit('d2', 0.4, '第二条'), hit('d1', 0.9, '第一条')]),
  ).builder.buildMessages();
  const tailTwo = onTwo[onTwo.length - 1];
  assert.ok(tailTwo !== undefined && typeof tailTwo.content === 'string');
  assert.ok(tailTwo.content.indexOf('第一条') < tailTwo.content.indexOf('第二条'));
});

test('m60-retrieval-context: 单尾消息不变量（repo-map 在位）——system 尾消息恰好 1 条且并含两段', async () => {
  // review-r5 P2-5：无 repo-map 场景区分不出「并入单条」与「另起一条」——补 repo-map 在位变体。
  const log = new AppendOnlyEventLog();
  log.hydrate([userEvent('任务甲')]);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess');
  const fakeEngine = {
    getRepoMapContext: async () => 'REPO_MAP_FIXTURE',
    getHybridRepoMapContext: async () => 'REPO_MAP_FIXTURE',
  };
  const supply = new RetrievalContextSupply({
    retrieval: fakeRetrieval([hit('d1', 0.9, '检索片段内容')]),
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 500, rewriter: 'off', rerank: 'off' },
    estimatorOf: (text) => Math.ceil(text.length / 4),
    audit: (report) => recorder.system(RetrievalSupplyFormat.encodeReport(report)),
  });
  const deps = {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools: { name: 'fake-tools', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess',
    workspaceRoot: '/tmp/fake-root',
    repoMapContext: fakeEngine,
    // 4-d-3-c：注入器随 deps 注入（core 不再现场 new；等价于组合根工厂 create 的产物）。
    repoMap: new RepoMapInjector({ workspaceRoot: '/tmp/fake-root', engine: fakeEngine as never }),
    retrievalContext: supply,
  } as unknown as ContextProjectionDeps;
  const messages = await new StepContextBuilder(deps).buildMessages();
  const systemMessages = messages.filter((m) => m.role === 'system');
  assert.equal(systemMessages.length, 1); // 唯一尾消息：repo-map 与检索片段不得各占一条
  const tail = systemMessages[0];
  assert.ok(tail !== undefined && typeof tail.content === 'string');
  assert.ok(tail.content.includes('REPO_MAP_FIXTURE'));
  assert.ok(tail.content.includes('检索片段内容'));
  // 尾消息在最后（前缀缓存不变量：动态段后置）。
  assert.equal(messages.indexOf(tail), messages.length - 1);
});

test('m60-retrieval-context: 审计事件落日志但不进模型——第二次组装投影剔除 MARKER', async () => {
  const { builder, log } = makeBuilder(
    [userEvent('任务甲')],
    fakeRetrieval([hit('d1', 0.9, '正常片段')]),
  );
  const first = await builder.buildMessages();
  const markerEvents = log
    .all()
    .filter(
      (e) =>
        e.type === 'system' &&
        typeof (e.payload as { content?: string }).content === 'string' &&
        (e.payload as { content: string }).content.startsWith(RETRIEVAL_SUPPLY_MARKER),
    );
  assert.equal(markerEvents.length, 1); // 机读留证恰好一条
  const second = await builder.buildMessages();
  assert.deepEqual(second, first); // 审计事件被投影剔除 ⇒ 组装结果幂等（不污染模型上下文）
});
