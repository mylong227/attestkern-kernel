/**
 * 同会话并发 resume 的单飞锁（2026-11-08 审计 P0 回归）。
 *
 * 旧实现：并发检查 `sessions.has(sessionId)` 在第一个 `await storage.load(...)` **之前**，
 * 而在跑登记却在 hydrate **之后**才发生 ⇒ 两个 `resume(sameId)` 都通过检查、各自 hydrate、
 * 各自跑回合；回合同的**全量快照覆盖写**互相覆盖，最终存档取决于完成顺序（模型上下文与
 * 磁盘事实源分叉）。本文件钉住三条不变量：
 *  A. 并发第二路在第一个 await 之前就被拒绝（同一错误文案），赢家恰好一个；
 *  B. 落盘事件数与赢家结果一致（输家一行都没写）；
 *  C. 槽位在成功/失败出口都被释放（失败回合不把会话永久锁死）。
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent } from '../../src/kernel/composition/agent.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import type { ModelPort, ModelOutput } from '../../src/contracts/ports/model/model.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';

// 本文件只审计并发控制流：关掉 repo-map 注入（避免索引整个仓库，慢且无关）。
process.env.ATTESTKERN_REPO_MAP = '0';

/** 审计专用空工作区。 */
const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-resume-race-'));

/**
 * 慢加载 + 记账存储：`load` 延迟 30ms（把 TOCTOU 窗口放大到必然命中），
 * 每次 `save` 都记录（sessionId + 事件条数），供断言「谁写了什么」。
 */
class LaggingSpyStorage implements StoragePort {
  public readonly name = 'lagging-spy';
  public readonly saves: { readonly sessionId: string; readonly count: number }[] = [];
  private readonly inner = new MemoryStorage();

  /**
   * @param sessionId 会话 id。
   * @param events 完整事件列表。
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    this.saves.push({ sessionId, count: events.length });
    await this.inner.save(sessionId, events);
  }

  /**
   * @param sessionId 会话 id。
   * @returns 该会话已落盘事件（30ms 后）。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    return this.inner.load(sessionId);
  }
}

/** 恒成功模型：不调工具、不写盘，把断言集中在会话抢占上。 */
const instantModel: ModelPort = {
  name: 'instant',
  generate: async (): Promise<ModelOutput> => ({ text: '完成' }),
};

/**
 * 构造 Agent（内存存储，模型可注入）。
 * @param storage 存储端口。
 * @param model 模型端口。
 * @returns 装配好的 Agent。
 */
const buildAgent = async (storage: StoragePort, model: ModelPort): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 4,
    model,
    storage,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
  });
  return new Agent(await Runtime.createRuntime(config));
};

test('模型执行中取消只中断本轮，释放监听器后可再次使用相同会话', async () => {
  const controller = new AbortController();
  let calls = 0;
  const agent = await buildAgent(new MemoryStorage(), {
    name: 'cancel-during-model',
    generate: async request => {
      if (++calls === 1) {
        assert.equal(request.signal?.aborted, false);
        controller.abort();
        assert.equal(request.signal?.aborted, true);
      }
      return { text: '完成' };
    },
  });
  const id = 'active-signal';
  await assert.rejects(agent.runTask({ prompt: '第一轮', signal: controller.signal }, undefined, undefined, id),
    (error: unknown) => error instanceof Error && ['CancelledError', 'AbortError'].includes(error.name));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.equal((await agent.resume(id, '重新执行')).finalText, '完成');
  assert.equal(calls, 2);
});

test('并发 resume(sameId)：恰好一路成功，另一路在第一个 await 前被拒绝且零落盘', async () => {
  const storage = new LaggingSpyStorage();
  const seed = await (await buildAgent(storage, instantModel)).runTask('种子任务');
  assert.ok(seed.events.length > 0, '种子会话应有事件');

  const agent = await buildAgent(storage, instantModel);
  const settled = await Promise.allSettled([
    agent.resume(seed.sessionId, 'A 路'),
    agent.resume(seed.sessionId, 'B 路'),
  ]);

  const fulfilled = settled.filter(
    (entry): entry is PromiseFulfilledResult<AgentResult> => entry.status === 'fulfilled',
  );
  const rejected = settled.filter(
    (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
  );
  assert.equal(fulfilled.length, 1, '并发同会话只允许一路成功（B 必须在 hydrate 前失败）');
  assert.equal(rejected.length, 1, '另一路必须被拒绝，不得两个回合各跑一遍');
  assert.match(
    String(rejected[0]?.reason),
    /已有回合在跑：不允许并发执行/u,
    '第二路必须保留既有错误类型/文案（调用方契约不变）',
  );

  const winner = fulfilled[0]?.value;
  assert.ok(winner !== undefined);
  const counts = storage.saves
    .filter((save) => save.sessionId === seed.sessionId)
    .map((save) => save.count);
  assert.ok(counts.length > 0, '赢家必须落盘');
  // 关键不变量：没有任何一次落盘超出赢家的事件数（输家一行都没写）。
  assert.equal(
    Math.max(...counts),
    winner.events.length,
    '落盘事件数必须与赢家结果一致（输家不得写事件，否则两份历史互相覆盖）',
  );
  assert.deepEqual(agent.runningSessionIds(), [], '回合结束后在跑表必须清空');
});

test('并发抢占后槽位释放：赢家收尾后同会话仍可继续 resume', async () => {
  const storage = new LaggingSpyStorage();
  const seed = await (await buildAgent(storage, instantModel)).runTask('先跑通一轮');
  const agent = await buildAgent(storage, instantModel);

  await Promise.allSettled([
    agent.resume(seed.sessionId, '赢家'),
    agent.resume(seed.sessionId, '输家'),
  ]);
  assert.deepEqual(agent.runningSessionIds(), []);

  const next = await agent.resume(seed.sessionId, '抢占结束后的续跑');
  assert.ok(
    next.events.length > seed.events.length,
    '槽位必须已释放：后续 resume 不得被上一次并发失败永久阻断',
  );
});

test('失败回合不泄漏预留槽位：异常出口后同会话仍可再次 resume', async () => {
  const storage = new LaggingSpyStorage();
  const seed = await (await buildAgent(storage, instantModel)).runTask('种子');
  let calls = 0;
  const boomOnce: ModelPort = {
    name: 'boom-once',
    generate: async (): Promise<ModelOutput> => {
      calls += 1;
      if (calls === 1) {
        throw new Error('上游模型 500');
      }
      return { text: '恢复完成' };
    },
  };
  const agent = await buildAgent(storage, boomOnce);

  await assert.rejects(agent.resume(seed.sessionId, '会炸的一轮'), /上游模型 500/u);
  assert.deepEqual(agent.runningSessionIds(), [], '回合异常出口必须释放槽位（不得泄漏预留）');

  const recovered = await agent.resume(seed.sessionId, '再来一轮');
  assert.equal(recovered.finalText, '恢复完成', '槽位释放后同一会话可正常续跑');
});

test('加载期取消：resume 在 hydrate 等待中按 Stop 即生效（占位期也要有取消令牌）', async () => {
  const storage = new LaggingSpyStorage();
  const seed = await (await buildAgent(storage, instantModel)).runTask('种子任务');
  const agent = await buildAgent(storage, instantModel);

  const run = agent.resume(seed.sessionId, '加载期取消');
  // 此刻回合仍在 `await storage.load`（30ms）：旧实现占位期无令牌，cancel 是空操作。
  agent.cancelCurrentRun('user', seed.sessionId);
  const settled = await Promise.allSettled([run]);

  assert.equal(
    settled[0]?.status,
    'rejected',
    '加载期取消必须让回合失败，而不是被静默忽略后照常完成',
  );
  const reason = String((settled[0] as PromiseRejectedResult).reason);
  assert.match(reason, /取消|Cancelled/u, `必须是结构化取消错误（实际：${reason}）`);
  assert.deepEqual(agent.runningSessionIds(), [], '取消出口必须释放槽位');
});
