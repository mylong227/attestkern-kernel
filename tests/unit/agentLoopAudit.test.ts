import { AdapterCombinationGuard } from '../../src/embed.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
// Agent loop 审计回归测试（2026-09-08）。
// 背景：连续多轮「模型 400 / 无结果 / 疑似死循环」的表象修复后，对主循环做一次
// 结构性体检。本文件把审计发现的缺陷逐个做成**可执行断言**（先红后绿）：
//  A. resume 会话本轮无输出时，finalText 串到上一轮历史答案（静默错误答案）；
//  B. 模型返回空输出（既无文本也无工具调用）时回合一步即终止，无重试、无兜底；
//  C. native（FFI）路径下 pre 钩子在工具**执行之后**才跑，失去拦截/审计语义；
//  D. 模型抛异常时整个回合的事件不落盘，会话历史丢失。
import { expect, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Agent } from '../../src/kernel/composition/agent.ts';
import { DefaultHostFacade } from '../../src/kernel/composition/defaultHostFacade.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';
import { TurnPolicy } from '../../src/kernel/core/turn/turnPolicy.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { ToolHookRunner } from '../../src/kernel/core/toolHookRunner.ts';
import { HarnessTexts } from '../../src/kernel/core/harnessTexts/harnessTexts.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { BudgetExceededError, type ModelPort, type ModelOutput, type ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';

// 关掉 repo-map 注入：本文件只审计主循环控制流，不希望索引整个仓库（慢且与断言无关）。
// node:test 每个测试文件独立进程，此处设置不会污染其它套件。
process.env.ATTESTKERN_REPO_MAP = '0';

/** 审计专用空工作区（避免 AGENTS.md / repo-map 等外部输入干扰控制流断言）。 */
const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-audit-'));

/** 构造独立运行时，模型和存储由用例传入。 */
const buildRuntime = async (
  storage: StoragePort,
  model: ModelPort,
  maxSteps = 4,
  configExtra: Record<string, unknown> = {},
) => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps,
    model,
    storage,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    ...configExtra,
  });
  return Runtime.createRuntime(config);
};

const buildAgent = async (...args: Parameters<typeof buildRuntime>): Promise<Agent> =>
  new Agent(await buildRuntime(...args));

test('并发 Agent 只使用各自宿主的编号和诊断日志', async () => {
  const run = async (name: string): Promise<void> => {
    const runtime = await buildRuntime(new MemoryStorage(), new MockModel());
    const host = new DefaultHostFacade();
    const traces: string[] = [];
    let sequence = 0;
    const agent = new Agent({
      ...runtime,
      host: {
        ...host,
        ids: { next: (prefix = 'evt') => [name, prefix, ++sequence].join('_') },
        log: { ...host.log, debug: (message) => {
          if (message === 'turn.start') traces.push(host.log.currentTrace() ?? '');
        } },
      },
    });
    const result = await agent.runTask('隔离测试');
    assert.equal(result.sessionId, name + '_sess_1');
    assert.deepEqual(traces, [result.sessionId]);
    assert.ok(result.events.length > 0);
    assert.ok(result.events.every(event => event.id.startsWith(name + '_evt_')));
  };
  await Promise.all([run('left'), run('right')]);
});

const allowApproval: ApprovalPort = { name: 'allow', decide: async () => 'allow' };
const sandboxOk: SandboxPort = { name: 'ok', check: async () => ({ allowed: true }) };
const toolsStub: ToolPort = {
  name: 'stub',
  list: () => [
    { name: 'shell.run', description: 'run shell', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (c) => ({ callId: c.id, ok: true, output: 'ok' }),
};

const recorderFor = (sid: string): SessionRecorder => {
  return new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sid);
}

/** 恒返回空输出的模型（既无 text 也无 toolCalls）。 */
// M88 起兜底摘要请求沿用主请求的 tools（保 provider 前缀缓存），不能再按 tools.length 判别；
// 改按「末条 user 消息是兜底交接指令」判别。
const emptyModel: ModelPort = {
  name: 'empty',
  generate: async (req: ModelRequest): Promise<ModelOutput> => {
    const last = req.messages[req.messages.length - 1];
    return last?.role === 'user' && last.content === HarnessTexts.runtime('finalizeHandoffPrompt')
      ? { text: '【兜底总结】' }
      : {};
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// A. resume 污染：本轮无输出却返回上一轮答案
// ─────────────────────────────────────────────────────────────────────────────
test('A. resume 会话本轮无输出时，finalText 不得串到上一轮历史答案', async () => {
  const storage = new MemoryStorage();
  const first = await (await buildAgent(storage, new MockModel())).runTask('第一次任务');
  assert.ok(first.finalText !== undefined && first.finalText !== '', '首轮应有文本');

  // 第二轮模型空转（不产文本、不调工具）。
  const second = await (await buildAgent(storage, emptyModel, 4)).resume(first.sessionId, '继续做');

  assert.notEqual(
    second.finalText,
    first.finalText,
    'BUG：本轮未产出任何内容，finalText 却返回了上一轮的历史答案（静默错误答案）',
  );
});

test('记忆固化把成功条数与失败结果写进当前会话审计', async () => {
  const sessionId = 's-memory-audit';
  const recorder = recorderFor(sessionId);
  recorder.toolCall('read', 'read_file', { path: 'a' });
  recorder.toolResult('read', true, 'text');
  const runner = new StepRunner({
    model: emptyModel, tools: toolsStub, approvals: allowApproval, sandbox: sandboxOk,
    repoMapContext: new RepoMapContextEngine(), recorder, sessionId,
  });
  const writeTargets = [join(WS_ROOT, 'memory.jsonl')];
  await runner.consolidateMemory({ name: 'ok', writeTargets, consolidate: async () => 2 });
  await runner.consolidateMemory({ name: 'fail', writeTargets, consolidate: async () => Promise.reject(new Error('unavailable')) });
  const audit = recorder.allEvents().filter((event) => event.type === 'effect');
  assert.deepEqual(audit.map((event) => event.payload), [
    { kind: 'memory-consolidation', added: 2, outcome: 'success' },
    { kind: 'memory-consolidation', outcome: 'failed' },
  ]);
});

// ─────────────────────────────────────────────────────────────────────────────
// B. 空输出（empty）一步即终止
// ─────────────────────────────────────────────────────────────────────────────
test('B. 模型持续空输出时，应重试/兜底而非一步即终止', async () => {
  const recorder = recorderFor('s-audit-b');
  const sr = new StepRunner({
    model: emptyModel,
    tools: toolsStub,
    approvals: allowApproval,
    sandbox: sandboxOk,
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-audit-b',
  });
  const tr = new TurnRunner({ stepRunner: sr, recorder, policy: TurnPolicy.of({ maxSteps: 3 }) });
  const outcome = await tr.run({ sessionId: 's-audit-b', workspaceRoot: '/tmp' });

  assert.ok(
    outcome.finalText !== undefined && outcome.finalText !== '',
    `BUG：模型连续空输出时回合一步即终止且无兜底，finalText=${String(outcome.finalText)}`,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// C. native 路径 pre 钩子顺序
// ─────────────────────────────────────────────────────────────────────────────
test('C. native（FFI）路径：pre 钩子必须先于工具执行', async () => {
  const order: string[] = [];
  const recorder = recorderFor('s-audit-c');
  const hooks = new ToolHookRunner();
  hooks.add({ pre: () => void order.push('pre') });

  let calls = 0;
  const model: ModelPort = {
    name: 'mock',
    generate: async (): Promise<ModelOutput> => {
      calls += 1;
      return calls === 1
        ? { toolCalls: [{ id: 'c1', name: 'shell.run', arguments: {} }] }
        : { text: '完成' };
    },
  };
  const native = {
    runTool: (call: ToolCall) => {
      order.push('exec');
      return { callId: call.id, ok: true, output: 'native-out' };
    },
  };
  const sr = new StepRunner({
    model,
    tools: toolsStub,
    approvals: allowApproval,
    sandbox: sandboxOk,
    repoMapContext: new RepoMapContextEngine(),
    recorder,
    sessionId: 's-audit-c',
    hooks,
    native,
  });
  await new TurnRunner({ stepRunner: sr, recorder, policy: TurnPolicy.of({ maxSteps: 4 }) }).run({
    sessionId: 's-audit-c',
    workspaceRoot: '/tmp',
  });

  assert.deepEqual(
    order,
    ['pre', 'exec'],
    'BUG：native 路径先执行工具再跑 pre 钩子，pre 已无法拦截/审计',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// D. 模型异常时的事件持久化
// ─────────────────────────────────────────────────────────────────────────────
test('D. 模型抛异常时，已产生的事件仍应落盘（不丢会话历史）', async () => {
  const inner = new MemoryStorage();
  let saveCalls = 0;
  let savedCount = 0;
  // 代理存储：统计异常路径下是否仍发生持久化。
  const spy: StoragePort = {
    name: 'spy',
    save: async (sid, evs) => {
      saveCalls += 1;
      savedCount = evs.length;
      await inner.save(sid, evs);
    },
    load: (sid) => inner.load(sid),
  };
  const boom: ModelPort = {
    name: 'boom',
    generate: async (): Promise<ModelOutput> => {
      throw new Error('上游模型 500');
    },
  };
  const agent = await buildAgent(spy, boom, 4);

  let threw = false;
  try {
    await agent.runTask('会炸的任务');
  } catch {
    threw = true;
  }

  assert.ok(threw, '模型异常应向上抛出（由调用方决定重试/上报）');
  assert.ok(
    saveCalls > 0 && savedCount > 0,
    'BUG：模型异常导致事件一条都没持久化，用户重进会话历史全丢',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// E/F. 回合失败留痕（2026-11-01，sess_mvm80p5g_1 复盘）：用户连发 4 条消息全部
// 零响应，转录里只有 user 事件、没有任何失败原因——排障无从下手。
// ─────────────────────────────────────────────────────────────────────────────
test('E. 模型抛异常时，转录里应留一条【回合失败】system 事件（含错误原因）', async () => {
  const storage = new MemoryStorage();
  const first = await (await buildAgent(storage, new MockModel())).runTask('先跑通一轮拿到会话');

  const boom: ModelPort = {
    name: 'boom',
    generate: async (): Promise<ModelOutput> => {
      throw new Error('上游模型 500');
    },
  };
  let threw = false;
  try {
    await (await buildAgent(storage, boom, 4)).resume(first.sessionId, '再炸一轮');
  } catch {
    threw = true;
  }
  assert.ok(threw, '异常仍应向上抛出（调用方的失败判定语义不变）');

  const events = await storage.load(first.sessionId);
  const noteTexts = events
    .filter((e) => e.type === 'system')
    .map((e) => String((e.payload as { content?: string } | undefined)?.content ?? ''));
  const notes = noteTexts.filter((t) => t.includes('【回合失败】'));
  assert.strictEqual(notes.length, 1, '失败必须留痕：转录里应恰有一条【回合失败】system 事件');
  assert.ok(
    notes[0]?.includes('上游模型 500'),
    '留痕必须包含错误原因，否则「为什么没有回复」依旧不可解释',
  );
});

test('F. 用户主动中止回合时，转录里不得出现【回合失败】（中止不是失败）', async () => {
  const storage = new MemoryStorage();
  const first = await (await buildAgent(storage, new MockModel())).runTask('先跑通一轮拿到会话');

  let started = false;
  const hanging: ModelPort = {
    name: 'hanging',
    generate: async (req: ModelRequest): Promise<ModelOutput> => {
      started = true;
      await new Promise<void>((_resolve, reject) => {
        const abort = () => reject(new Error('请求已中止（模拟 fetch abort）'));
        if (req.signal?.aborted) {
          abort();
          return;
        }
        req.signal?.addEventListener('abort', abort, { once: true });
      });
      return { text: 'unreachable' };
    },
  };
  const agent = await buildAgent(storage, hanging, 4);
  const run = agent.resume(first.sessionId, '挂起的回合');
  for (let i = 0; i < 200 && !started; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(started, '回合应已进入在飞模型调用，否则取消路径测不到');

  agent.cancelCurrentRun('user', first.sessionId);
  await run.catch(() => undefined);

  const events = await storage.load(first.sessionId);
  const notes = events
    .filter((e) => e.type === 'system')
    .map((e) => String((e.payload as { content?: string } | undefined)?.content ?? ''))
    .filter((t) => t.includes('【回合失败】'));
  assert.strictEqual(
    notes.length,
    0,
    '用户中止不是回合失败，不得写【回合失败】（客户端已有「已中止」收口）',
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// G. M19-b：可重试的模型瞬时错误（429 等，模型层退避已耗尽）不再杀死整个回合——
//    步级限额重试后由下一次成功收敛；超限（>2 次）仍走既有回合失败落账。
//    本用例关掉模型层重试（modelRetry:false），直接驱动步级重试路径。
// ─────────────────────────────────────────────────────────────────────────────
test('G. 可重试模型错误不杀死回合：步级重试后收敛，且转录留【模型瞬时错误】痕迹', async () => {
  const storage = new MemoryStorage();
  let calls = 0;
  const flaky: ModelPort = {
    name: 'flaky',
    generate: async (): Promise<ModelOutput> => {
      calls += 1;
      if (calls <= 2) {
        throw new ModelCallError('rate limited', { status: 429, retryable: true });
      }
      return { text: '恢复完成' };
    },
  };
  const agent = await buildAgent(storage, flaky, 4, { modelRetry: false });

  const result = await agent.runTask('瞬时抖动任务');

  assert.strictEqual(result.finalText, '恢复完成', '步级重试后应成功并正常收尾');
  assert.ok(calls >= 3, '至少两次 429 + 一次成功（回合末尾的完成闸门自检可能再加一次）');
  const events = await storage.load(result.sessionId);
  const retryNotes = events
    .filter((e) => e.type === 'system')
    .map((e) => String((e.payload as { content?: string } | undefined)?.content ?? ''))
    .filter((t) => t.includes('【模型瞬时错误】'));
  assert.ok(retryNotes.length >= 1, '步级重试应在转录里留痕（可观测）');
  assert.strictEqual(
    notesOf(events, '【回合失败】').length,
    0,
    '可重试错误被步级恢复，不得写【回合失败】',
  );
});

test('G2. 步级重试超限（连续 3 次 429）仍按回合失败收口（fail-closed 不变）', async () => {
  const storage = new MemoryStorage();
  const first = await (await buildAgent(storage, new MockModel())).runTask('先跑通一轮拿到会话');

  const always: ModelPort = {
    name: 'always-429',
    generate: async (): Promise<ModelOutput> => {
      throw new ModelCallError('rate limited', { status: 429, retryable: true });
    },
  };
  let threw = false;
  try {
    await (await buildAgent(storage, always, 4, { modelRetry: false })).resume(first.sessionId, '持续限流任务');
  } catch {
    threw = true;
  }
  assert.ok(threw, '重试预算耗尽后应向上抛出');
  const events = await storage.load(first.sessionId);
  const failed = notesOf(events, '【回合失败】');
  assert.strictEqual(failed.length, 1, '超限后恰走一次【回合失败】落账（fail-closed 不变）');
});

/** 从事件流提取含指定标记的 system 文本。 */
const notesOf = (
  events: readonly { readonly type: string; readonly payload?: unknown }[],
  marker: string,
): string[] => {
  return events
    .filter((e) => e.type === 'system')
    .map((e) => String((e.payload as { content?: string } | undefined)?.content ?? ''))
    .filter((t) => t.includes(marker));
}

test('R30：路由预占失败按美元预算停机，事件保留前一次派发的用量', async () => {
  const usage = { promptTokens: 2, completionTokens: 6, totalTokens: 8 };
  const agent = await buildAgent(new MemoryStorage(), {
    name: 'metered',
    generate: async () => {
      throw new BudgetExceededError('reserve blocked', {
        limitUsd: 15, spentUsd: 6, model: 'B', usage, attempts: 1,
      });
    },
  });
  const result = await agent.runTask('run');
  assert.equal(result.stopReason, 'usd_budget');
  assert.equal(result.usageTokens, 8);
  assert.equal(result.truncated, true);
  assert.equal(result.finalText, HarnessTexts.runtime('incompleteTurnHandoff'));
  const events = result.events.filter(event => event.type === 'model');
  assert.equal(events.length, 1);
  expect(events[0]?.payload).toMatchObject({ usage, timing: { attempts: 1, outcome: 'error' } });
});

test('R31：已交付文本或工具参数后，过载、限流和上下文报错均不得触发外层重发', async () => {
  for (const status of [503, 400, 429]) {
    let calls = 0;
    let backups = 0;
    const model: ModelPort = {
      name: 'interrupted',
      generate: async () => ({ text: 'unexpected' }),
      stream: async (_request, callbacks) => {
        if (++calls > 1) return { text: 'duplicated' };
        if (status === 503) callbacks.onToolInput?.({ id: 'x', partialJson: '{"path":' });
        else callbacks.onText('partial');
        throw new ModelCallError('prompt too long', { status, retryable: status === 429 });
      },
    };
    const agent = await buildAgent(new MemoryStorage(), model, 3, {
      modelRetry: status !== 429,
      live: { onTextDelta: () => {}, onToolInput: () => {} }, compactionMaxTokens: 2000,
      fallbackModel: { name: 'backup', capabilities: ['tools'], generate: async () => {
        backups++;
        return { text: 'unexpected' };
      } },
    });
    await assert.rejects(agent.runTask('run'), { status });
    assert.equal(calls, 1);
    assert.equal(backups, 0);
  }
});

test('R30：主模型明确禁止重试时，503 不触发显式备用模型', async () => {
  let backups = 0;
  const primary: ModelPort = { name: 'primary', generate: async () => {
    throw new ModelCallError('refused', { status: 503, retryable: false });
  } };
  const agent = await buildAgent(new MemoryStorage(), primary, 3, {
    fallbackModel: { name: 'backup', capabilities: ['tools'], generate: async () => {
      backups++;
      return { text: 'unexpected' };
    } },
  });
  await assert.rejects(agent.runTask('run'), { status: 503, retryable: false });
  assert.equal(backups, 0);
});

test('H. M19-c：主模型过载（529）自动切换备用模型（LR-04 死代码首次接通装配）', async () => {
  const storage = new MemoryStorage();
  let primaryCalls = 0;
  const overloaded: ModelPort = {
    name: 'primary',
    generate: async (): Promise<ModelOutput> => {
      primaryCalls += 1;
      throw new ModelCallError('overloaded', { status: 529, retryable: true });
    },
  };
  const backup: ModelPort = {
    name: 'backup',
    generate: async (): Promise<ModelOutput> => ({ text: '备用模型接管' }),
  };
  const agent = await buildAgent(storage, overloaded, 4, {
    modelRetry: false,
    fallbackModel: { ...backup, capabilities: ['tools'] },
  });

  const result = await agent.runTask('过载降级任务');

  assert.strictEqual(result.finalText, '备用模型接管', '回合由备用模型完成');
  assert.ok(primaryCalls >= 1, '主模型在首次过载后即降级（回合末尾的自检闸门可能再加调用）');
  const events = await storage.load(result.sessionId);
  assert.ok(notesOf(events, '【模型过载】').length >= 1, '降级必须在转录留痕（可观测）');
});

test('I. M19-d：工具连续失败 3 次后，下一步上下文注入【工具异常】诊断提示', async () => {
  const storage = new MemoryStorage();
  let modelCalls = 0;
  const systemTails: string[] = [];
  const failingTool: ToolPort = {
    name: 'failing',
    list: () => [
      { name: 'boom_tool', description: 'always fails', parameters: { type: 'object', properties: {} } },
    ],
    execute: async (c) => ({ callId: c.id, ok: false, error: 'disk on fire' }),
  };
  const scripted: ModelPort = {
    name: 'scripted',
    generate: async (req): Promise<ModelOutput> => {
      modelCalls += 1;
      systemTails.push(
        req.messages
          .filter((m) => m.role === 'system')
          .map((m) => String(m.content))
          .join('\n'),
      );
      if (modelCalls <= 3) {
        return { toolCalls: [{ id: `c${String(modelCalls)}`, name: 'boom_tool', arguments: {} }] };
      }
      return { text: 'done' };
    },
  };
  // 注：boom_tool 不在 RETRYABLE_TOOLS 白名单，失败一次即落结果，不重试。
  const agent = await buildAgent(storage, scripted, 8, { tools: failingTool });

  const result = await agent.runTask('毒工具任务');

  assert.strictEqual(result.finalText, 'done');
  assert.ok(modelCalls >= 4, '三次失败调用 + 一次收尾');
  const poisonCall = systemTails.find((t) => t.includes('【工具异常】'));
  assert.ok(poisonCall !== undefined, '第 4 步上下文应含毒工具提示（回合末尾自检调用的空尾段不算）');
  assert.ok(poisonCall.includes('boom_tool'), '提示必须点名失败工具');
  assert.ok(poisonCall.includes('disk on fire'), '提示必须带最近错误摘要');
});

test('J. M19-e：挂死工具被看门狗放弃——补失败结果、回合继续、不再冻结', async () => {
  const storage = new MemoryStorage();
  let modelCalls = 0;
  const hangingTool: ToolPort = {
    name: 'hanging',
    list: () => [
      { name: 'hang_tool', description: 'never returns', parameters: { type: 'object', properties: {} } },
    ],
    execute: async () => new Promise<never>(() => undefined),
  };
  const scripted: ModelPort = {
    name: 'scripted-hang',
    generate: async (): Promise<ModelOutput> => {
      modelCalls += 1;
      if (modelCalls === 1) {
        return { toolCalls: [{ id: 'h1', name: 'hang_tool', arguments: {} }] };
      }
      return { text: '看门狗后继续' };
    },
  };
  const agent = await buildAgent(storage, scripted, 4, { tools: hangingTool, toolCallTimeoutMs: 50 });

  const started = Date.now();
  const result = await agent.runTask('挂死任务');
  const elapsed = Date.now() - started;

  assert.strictEqual(result.finalText, '看门狗后继续', '看门狗放弃后回合应继续并收尾');
  assert.ok(elapsed < 5_000, `看门狗应在毫秒级放弃而非冻结，实际 ${String(elapsed)}ms`);
  const events = await storage.load(result.sessionId);
  const failure = events
    .filter((e) => e.type === 'tool_result')
    .map((e) => String((e.payload as { error?: string } | undefined)?.error ?? ''))
    .find((t) => t.includes('看门狗'));
  assert.ok(failure !== undefined, '超时必须给模型一条可读的看门狗失败结果');
});
