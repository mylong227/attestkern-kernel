/**
 * M92 会话级前缀计量器判据：跨回合（含 resume）复用同一计量器——「相邻请求」口径真正
 * 覆盖 provider 缓存的主要命中面。旧实现计量器每回合新建 ⇒ 每回合首请求无基准，
 * 跨回合复用率从未被测量（scripts/eval/prefixStabilityProbe.mjs 实测：逐请求读数
 * null→值→null→值 交替）。二轮 review 收口：runtime 作用域（WeakMap）隔离同进程
 * 多 Runtime 实例。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SessionSlotRegistry } from '../../src/kernel/core/sessionSlotRegistry.ts';
import { ContextPrefixMeter } from '../../src/kernel/context/contextPrefixMeter.ts';
import { StepRunner } from '../../src/kernel/core/stepRunner.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';

/** meter 槽位工厂（注册表测试通用）。 */
const meterOf = (): ContextPrefixMeter => new ContextPrefixMeter();

const SESSION = 's-prefix-meter-cross-turn';

/** 恒定文本模型（读数只看前缀测量面）。 */
const echoModel: ModelPort = {
  name: 'echo',
  generate: async (_request: ModelRequest): Promise<ModelOutput> => ({ text: '完成' }),
};

/** 组装一个 StepRunner（同 scope+sessionId 即取同一注册计量器）。 */
const runnerOf = (sessionId: string, runtimeScope?: object): StepRunner =>
  new StepRunner({
    model: echoModel,
    tools: { name: 'none', list: () => [], execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }) },
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId),
    sessionId,
    ...(runtimeScope !== undefined ? { runtimeScope } : {}),
  });

test('m92-session-prefix-meter: 注册表生命周期——同会话同实例 / 会话隔离 / 命中续命', () => {
  const scopeA: object = { scope: 'a' };
  const first = SessionSlotRegistry.slotOf(scopeA, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf);
  assert.equal(SessionSlotRegistry.slotOf(scopeA, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf), first, '同会话必须取同一实例');
  assert.notEqual(
    SessionSlotRegistry.slotOf(scopeA, 'other', SessionSlotRegistry.SLOT_PREFIX_METER, meterOf),
    first,
    '不同会话必须不同实例',
  );
  assert.equal(SessionSlotRegistry.slotOf(scopeA, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf), first, '命中续命后仍是同一实例');
  assert.equal(SessionSlotRegistry.sizeOf(scopeA), 2, '观测出口如实计数');
});

test('m92-session-prefix-meter: runtime 作用域隔离——同 sessionId 跨 Runtime 不串读数', () => {
  const scopeA: object = { scope: 'a' };
  const scopeB: object = { scope: 'b' };
  assert.notEqual(
    SessionSlotRegistry.slotOf(scopeA, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf),
    SessionSlotRegistry.slotOf(scopeB, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf),
    '同 sessionId 跨作用域必须不同实例（二轮 review P2-4）',
  );
  SessionSlotRegistry.slotOf(scopeA, SESSION, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf);
  assert.equal(
    SessionSlotRegistry.sizeOf(scopeB),
    1,
    '作用域内计数互不污染',
  );
});

test('m92-session-prefix-meter: LRU 上限——超限恰好驱逐一个最旧项、续命项保留（僵尸会话兜底）', () => {
  const scope: object = { scope: 'lru' };
  // 装满上限（s0 最旧）。
  for (let i = 0; i < SessionSlotRegistry.MAX_SESSIONS_PER_SCOPE; i += 1) {
    SessionSlotRegistry.slotOf(scope, `/lru-${String(i)}`, SessionSlotRegistry.SLOT_PREFIX_METER, meterOf);
  }
  assert.equal(SessionSlotRegistry.sizeOf(scope), SessionSlotRegistry.MAX_SESSIONS_PER_SCOPE);
  // 访问 s0（续命到队尾；此时最旧变为 s1——meterOf 语义即续命，此处顺带取实例）。
  const s0Captured = SessionSlotRegistry.slotOf(scope, '/lru-0', SessionSlotRegistry.SLOT_PREFIX_METER, meterOf);
  assert.equal(SessionSlotRegistry.sizeOf(scope), SessionSlotRegistry.MAX_SESSIONS_PER_SCOPE);
  // 再进一个新会话：必须恰好驱逐一个（容量恒定），且被驱逐的是未续命的 s1（不是刚续命的 s0）。
  SessionSlotRegistry.slotOf(scope, '/lru-new', SessionSlotRegistry.SLOT_PREFIX_METER, meterOf);
  assert.equal(
    SessionSlotRegistry.sizeOf(scope),
    SessionSlotRegistry.MAX_SESSIONS_PER_SCOPE,
    '超限后容量必须恒定（恰好驱逐一个）',
  );
  assert.equal(
    SessionSlotRegistry.slotOf(scope, '/lru-0', SessionSlotRegistry.SLOT_PREFIX_METER, meterOf),
    s0Captured,
    '刚续命的会话必须保留原实例（驱逐的是最旧未续命项）',
  );
});

test('m92-session-prefix-meter: 跨 StepRunner（同 sessionId）共用计量器——跨回合首请求有基准', async () => {
  const scope: object = { scope: 'cross-turn' };
  const first = runnerOf(SESSION, scope);
  await first.run({ sessionId: SESSION, workspaceRoot: process.cwd() });
  assert.equal(
    first.contextOfLastStep?.prefixReuseRatio,
    undefined,
    '会话首请求必须无基准（不臆造）',
  );
  // 第二「回合」= 新 StepRunner、同 scope+sessionId（resume 形态；finish 不清计量器——
  // resume 模型无「会话终结」事件，LRU 是唯一回收机制）。
  const second = runnerOf(SESSION, scope);
  await second.run({ sessionId: SESSION, workspaceRoot: process.cwd() });
  assert.ok(
    second.contextOfLastStep?.prefixReuseRatio !== undefined,
    '跨回合首请求必须继承上一回合基准（复用率可测）——旧实现恒 undefined',
  );
  // 换会话：从零起算（诚实边界，不串基准）。
  const fresh = runnerOf(SESSION + '-fresh', scope);
  await fresh.run({ sessionId: SESSION + '-fresh', workspaceRoot: process.cwd() });
  assert.equal(
    fresh.contextOfLastStep?.prefixReuseRatio,
    undefined,
    '新会话首请求必须无基准（不串旧会话基准）',
  );
});
