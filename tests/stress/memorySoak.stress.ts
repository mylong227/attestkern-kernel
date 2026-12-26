/**
 * 内存与信息完整性压力测试（2026-11-10 信息保全改造）。
 *
 * 目标不是「跑得动」，而是同时证明两件事：
 *  A. 有界：长会话/多会话/大日志下堆增长受控（显式 gc 后比较，阈值取宽松数量级）；
 *  B. 不丢用户信息：活动会话检索不被淘汰、淘汰后可从存档重放恢复、压缩摘要全文可读回、
 *     工作台缓冲淘汰后存档仍是完整事实源、效果日志超 8 MiB 仍可 resume。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { EffectJournal } from '../../src/kernel/adapters/storage/effectJournal.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { WorkbenchHub } from '../../src/kernel/workbench/workbenchHub.ts';
import type { SpillHandle } from '../../src/contracts/ports/memory/spill/spillHandle.ts';
import type { SpillPort } from '../../src/contracts/ports/memory/spill/spillPort.ts';
import type { RetrievalDoc } from '../../src/contracts/ports/retrieval/retrievalDoc.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import {
  Agent,
  AutoApproval,
  ConfigFactory,
  JsonlStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
  type ToolPort,
} from '../../src/index.ts';

/** 显式 gc（stress 配置已加 --expose-gc）；无 gc 时退化为直接读数。 */
const heapUsed = (): number => {
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  return process.memoryUsage().heapUsed;
};

/** 造一条检索文档。 */
const docOf = (sessionId: string, id: string, text: string): RetrievalDoc => ({
  id,
  sessionId,
  seq: Number(id.replace(/\D/gu, '')) || 0,
  role: 'user',
  text,
  ts: new Date().toISOString(),
});

test('stress.retrieval-retention：活动会话不被淘汰；release 后可回收；重放可恢复', () => {
  const index = new Bm25MemoryIndex({ maxDocs: 20, maxChars: 10_000_000 });
  index.retainSession('sess-active');
  for (let i = 0; i < 100; i += 1) {
    index.index(docOf('sess-active', `a${String(i)}`, `keepA${String(i)} 活动会话历史`));
  }
  assert.ok(index.size > 20, '活动会话允许暂时超预算（信息优先）');
  assert.equal(index.search('keepA0', 1, 'sess-active').length, 1, '活动会话最早历史必须可召回');

  index.releaseSession('sess-active');
  for (let i = 0; i < 100; i += 1) {
    index.index(docOf('sess-ended', `b${String(i)}`, `other${String(i)} 已结束会话`));
  }
  assert.ok(index.size <= 20, `释放后必须回落到预算内（实际 ${String(index.size)}）`);
  assert.equal(index.search('keepA0', 1, 'sess-active').length, 0, '被淘汰的历史不再在索引中');

  // 模拟 resume：SessionRecorder 从存档重放整段历史并重新索引。
  index.retainSession('sess-active');
  for (let i = 0; i < 100; i += 1) {
    index.index(docOf('sess-active', `a${String(i)}`, `keepA${String(i)} 活动会话历史`));
  }
  assert.equal(index.search('keepA0', 1, 'sess-active').length, 1, '重放后旧历史必须恢复可召回');
  index.releaseSession('sess-active');
});

test('stress.workbench-buffer：缓冲淘汰不影响存档事实源（信息不丢）', async () => {
  const storage = new MemoryStorage();
  const events = Array.from({ length: 50 }, (_, seq): SessionEvent => ({
    id: `s1-${String(seq)}`,
    type: 'user',
    sessionId: 's1',
    timestamp: new Date(seq).toISOString(),
    seq,
    payload: { content: `第 ${String(seq)} 条用户消息` },
  }));
  await storage.save('s1', events);
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 10, maxSessions: 2 });
  for (const event of events) hub.emit(event);
  assert.ok(hub.eventsOf('s1').length <= 10, '内存缓冲必须有界');
  assert.ok(hub.bufferedEventCount() <= 10);
  const stored = await storage.load('s1');
  assert.equal(stored.length, 50, '存档必须保留全部 50 条（事实源不可被缓冲淘汰影响）');
});

/** 外溢桩：完整保存每一代摘要，模拟 spill_read。 */
class RecordingSpill implements SpillPort {
  public readonly name = 'recording-spill';
  public readonly store = new Map<string, string>();
  public totalBytes = 0;
  private seq = 0;

  public async spill(content: string, _sessionId: string): Promise<SpillHandle> {
    this.seq += 1;
    const id = `spill-${String(this.seq)}`;
    this.store.set(id, content);
    this.totalBytes += content.length;
    return { id, bytes: Buffer.byteLength(content, 'utf8') };
  }

  public async read(id: string): Promise<string | undefined> {
    return this.store.get(id);
  }
}

/** 沿 spill 引用链查找用户目标（证明信息可读回，而不是被截掉）。 */
const reachableGoal = async (
  spill: SpillPort,
  text: string,
  goal: string,
  depth = 0,
): Promise<boolean> => {
  if (text.includes(goal)) return true;
  if (depth > 300) return false;
  const match = /spill_read 读取 id「([^」]+)」/u.exec(text);
  if (match?.[1] === undefined) return false;
  const full = await spill.read(match[1]);
  return full === undefined ? false : reachableGoal(spill, full, goal, depth + 1);
};

test('stress.compaction-spill：120 轮压缩内联有界，用户目标沿 spill 链可读回', async () => {
  const spill = new RecordingSpill();
  const goal = '用户目标：交付必须保留 Windows 路径、构建顺序与回滚步骤。';
  const compactor = new ContextCompactor({
    maxTokens: 260,
    keepRecent: 2,
    deterministicShrink: false,
    spill,
  });
  const round = (i: number): readonly ModelMessage[] => [
    { role: 'user', content: `任务 ${String(i)}：${'读取并核对细节'.repeat(45)}` },
    { role: 'assistant', content: `第 ${String(i)} 轮调用工具。` },
    { role: 'assistant', content: `第 ${String(i)} 轮结论：${'结论事实'.repeat(50)}` },
  ];
  let messages: readonly ModelMessage[] = [{ role: 'user', content: goal }, ...round(1)];
  let state: Awaited<ReturnType<ContextCompactor['compact']>>['state'];
  for (let i = 2; i <= 120; i += 1) {
    messages = [...messages, ...round(i)];
    const result = await compactor.compact(messages, state, undefined, true, 'sess-soak');
    state = result.state;
    assert.ok(state !== undefined, `第 ${String(i)} 轮必须写回游标`);
    assert.ok(
      state.summary.length <= 30_000,
      `内联摘要必须有界（第 ${String(i)} 轮 ${String(state.summary.length)} 字）`,
    );
  }
  assert.ok(spill.store.size > 0, '必须发生外溢（否则摘要会无限增长）');
  assert.ok(
    spill.totalBytes < 8 * 1024 * 1024,
    `外溢总量应随轮数线性（实际 ${String(spill.totalBytes)} 字节）`,
  );
  assert.equal(
    await reachableGoal(spill, state!.summary, goal),
    true,
    '用户最初目标必须沿 spill 链可读回',
  );
});

test('stress.effect-journal：>8 MiB 日志可流式重放，内存条目有界且未完成意图保留', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-stress-effect-'));
  try {
    const effectsDir = join(root, '.attestkern', 'effects');
    await mkdir(effectsDir, { recursive: true });
    const path = join(effectsDir, 'soak.jsonl');
    const lines: string[] = [];
    const total = EffectJournal.MAX_COMPLETED_ENTRIES + 20_000;
    for (let i = 0; i < total; i += 1) {
      const id = `e-${String(i)}`;
      lines.push(
        JSON.stringify({
          kind: 'intent',
          effectId: id,
          sessionId: 'soak',
          toolCallId: `call-${String(i)}`,
          toolName: 'shell',
          effectClass: 'at_most_once',
          at: '2026-11-10T00:00:00.000Z',
        }),
        JSON.stringify({ kind: 'result', effectId: id, ok: true, at: '2026-11-10T00:00:01.000Z' }),
      );
    }
    lines.push(
      JSON.stringify({
        kind: 'intent',
        effectId: 'e-unfinished',
        sessionId: 'soak',
        toolCallId: 'call-unfinished',
        toolName: 'shell',
        effectClass: 'at_most_once',
        at: '2026-11-10T00:00:02.000Z',
      }),
    );
    await writeFile(path, `${lines.join('\n')}\n`, 'utf8');
    const before = heapUsed();
    const journal = EffectJournal.open(path);
    const growth = heapUsed() - before;
    assert.ok(growth < 120 * 1024 * 1024, `流式重放堆增长应 < 120MB（实际 ${String(Math.round(growth / 1024 / 1024))}MB）`);
    assert.equal(journal.reconcile('call-unfinished').state, 'unknown', '未完成意图必须保留');
    assert.ok(
      journal.entries().length <= EffectJournal.MAX_COMPLETED_ENTRIES * 2 + 1,
      `内存条目必须有界（实际 ${String(journal.entries().length)}）`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stress.concurrent-sessions：8 并发会话各跑满 20 步，登记/缓冲全部释放', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-stress-concurrent-'));
  try {
    let seq = 0;
    const model: ModelPort = {
      name: 'tool-loop',
      generate: async () => {
        seq += 1;
        return {
          toolCalls: [{ id: `call-${String(seq)}`, name: 'nop', arguments: { n: seq } }],
        };
      },
    };
    const tools: ToolPort = {
      name: 'nop',
      list: () => [{ name: 'nop', description: 'noop', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 20,
      model,
      storage: new JsonlStorage(join(workspaceRoot, '.store')),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const agent = new Agent(runtime);
    const before = heapUsed();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        agent.runTask(`并发任务 ${String(i)}`, undefined, undefined, `conc-${String(i)}`),
      ),
    );
    const growth = heapUsed() - before;
    assert.equal(results.length, 8);
    for (const result of results) {
      assert.ok(result.steps >= 20, `每个会话必须跑满步数（实际 ${String(result.steps)}）`);
    }
    assert.equal(agent.runningSessionIds().length, 0, '全部回合必须释放登记');
    assert.ok(
      growth < 150 * 1024 * 1024,
      `8 并发会话堆增长应 < 150MB（实际 ${String(Math.round(growth / 1024 / 1024))}MB）`,
    );
    for (let i = 0; i < 8; i += 1) {
      const events = await agent.eventsOf(`conc-${String(i)}`);
      assert.ok(events.length > 0, `会话 conc-${String(i)} 历史必须可读`);
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

test('stress.multi-session-soak：60 会话串行运行，堆增长有界且历史仍可读', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-stress-sessions-'));
  try {
    const model: ModelPort = {
      name: 'soak-model',
      generate: async () => ({ text: '已处理本轮任务，结论已写入。' }),
    };
    const tools: ToolPort = {
      name: 'soak-tools',
      list: () => [],
      execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
    };
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 4,
      model,
      storage: new JsonlStorage(join(workspaceRoot, '.store')),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const agent = new Agent(runtime);
    const before = heapUsed();
    for (let i = 0; i < 60; i += 1) {
      const result = await agent.runTask(
        `第 ${String(i)} 个会话：复核配置并给出结论`,
        undefined,
        undefined,
        `soak-${String(i)}`,
      );
      assert.equal(result.finalText, '已处理本轮任务，结论已写入。');
    }
    const growth = heapUsed() - before;
    assert.ok(
      growth < 120 * 1024 * 1024,
      `60 会话堆增长应 < 120MB（实际 ${String(Math.round(growth / 1024 / 1024))}MB）`,
    );
    const first = await agent.eventsOf('soak-0');
    assert.ok(first.length > 0, '最早会话的历史必须仍可读（信息不丢）');
    assert.equal(agent.runningSessionIds().length, 0, '会话收尾必须释放全部在跑登记');
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});
