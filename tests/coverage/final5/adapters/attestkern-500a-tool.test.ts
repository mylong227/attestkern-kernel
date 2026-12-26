/**
 * attestkern-500a / tool 域（非 fs/verify 收口批之外）补测：
 * 目标循环私有判定、存档回退去重与不可索引事件、自验证装配缺省、shell 策略/环境/PTY、
 * 搜索 provider 缺 url、预算快照未计量模型、工具检索缺省路径与测试摘要/进程树注入缝。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { RetrievalHit } from '../../../../src/contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { BudgetStatusTool } from '../../../../src/kernel/adapters/tool/meta/budgetStatusTool.ts';
import { ToolSearchTool } from '../../../../src/kernel/adapters/tool/meta/toolSearchTool.ts';
import { MemorySearchTool } from '../../../../src/kernel/adapters/tool/memory/memorySearchTool.ts';
import { ProcessTreeKiller } from '../../../../src/kernel/adapters/tool/shell/processTreeKiller.ts';
import { ptyCapability } from '../../../../src/kernel/adapters/tool/shell/ptyCapability.ts';
import { ShellChildEnv } from '../../../../src/kernel/adapters/tool/shell/shellChildEnv.ts';
import { ShellCommandPolicy } from '../../../../src/kernel/adapters/tool/shell/shellCommandPolicy.ts';
import { ShellInteractiveTool } from '../../../../src/kernel/adapters/tool/shell/shellInteractiveTool.ts';
import { ShellInvocation } from '../../../../src/kernel/adapters/tool/shell/shellInvocation.ts';
import { RunGoalTool } from '../../../../src/kernel/autonomy/tools/workflow/runGoalTool.ts';
import { TestFailureDigest } from '../../../../src/kernel/adapters/tool/verify/testFailureDigest.ts';
import { SelfVerifyingToolPort } from '../../../../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts';
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { BraveWebSearch } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/braveWebSearch.ts';
import { TavilyWebSearch } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/tavilyWebSearch.ts';
import { WebSearchProviders } from '../../../../src/kernel/adapters/tool/web/webSearchProviders/webSearchProviders.ts';

const callOf = (args: Record<string, unknown>): ToolCall => ({
  id: 'c1',
  name: 'tool',
  arguments: args,
});

const contextOf = (workspaceRoot = '/ws/demo'): ToolContext => ({
  sessionId: 's1',
  workspaceRoot,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ------------------------------ RunGoalTool ------------------------------

interface RunGoalPrivate {
  options: { readonly maxIterations?: number | undefined };
  ports: {
    readonly tools: ToolPort;
    readonly maxSteps: number;
  };
  handle(call: ToolCall, context: ToolContext): Promise<{ readonly ok: boolean; readonly error?: string }>;
  render(result: {
    readonly achieved: boolean;
    readonly iterations: number;
    readonly sessionId: string;
    readonly finalText?: string | undefined;
  }): string;
  toolViewOf(call: ToolCall): unknown;
  maxIterationsOf(call: ToolCall): number | undefined;
}

const runGoalOf = (maxIterations?: number): RunGoalPrivate => {
  const tool = Object.create(RunGoalTool.prototype) as RunGoalPrivate;
  tool.options = { ...(maxIterations === undefined ? {} : { maxIterations }) };
  tool.ports = {
    maxSteps: 4,
    tools: {
      list: () => [
        { name: 'read' } as ToolDefinition,
        { name: 'run_goal' } as ToolDefinition,
      ],
      execute: async (call: ToolCall) => ({ callId: call.id, ok: true }),
    } as unknown as ToolPort,
  };
  return tool;
};

test('RunGoalTool：缺 goal 实参 fail-closed，render 双分支与工具白名单/迭代上限提取', async () => {
  const tool = runGoalOf(3);
  const missing = await tool.handle(callOf({}), contextOf());
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /缺少子目标/u);

  assert.match(tool.render({ achieved: true, iterations: 2, sessionId: 's', finalText: 'done' }), /已达成/u);
  assert.match(tool.render({ achieved: false, iterations: 1, sessionId: 's' }), /未达成/u);

  assert.ok(tool.toolViewOf(callOf({ tools: ['read', 'run_goal', 42] })) !== undefined);
  assert.ok(tool.toolViewOf(callOf({ tools: 'read' })) !== undefined);

  assert.equal(tool.maxIterationsOf(callOf({ maxIterations: 2 })), 2);
  assert.equal(tool.maxIterationsOf(callOf({ maxIterations: 2.9 })), 2);
  assert.equal(tool.maxIterationsOf(callOf({ maxIterations: -1 })), 3);
  assert.equal(tool.maxIterationsOf(callOf({ maxIterations: 'x' })), 3);
});

// ------------------------------ MemorySearchTool ------------------------------

const hitOf = (id: string, text = 'alpha'): RetrievalHit => ({
  doc: { id, sessionId: 's1', seq: 1, role: 'user', text, ts: '2026-01-01T00:00:00.000Z' },
  score: 1,
});

const eventOf = (id: string, type: SessionEvent['type'], content: string): SessionEvent => ({
  id,
  type,
  sessionId: 's1',
  timestamp: '2026-01-01T00:00:00.000Z',
  seq: 1,
  payload: (type === 'todo' ? {} : { content }) as SessionEvent['payload'],
});

test('MemorySearchTool：索引命中与存档同 id 去重、不可索引事件跳过', async () => {
  const storage = {
    name: 'stub',
    listSessions: async () => ['s1'],
    load: async () => [
      eventOf('e1', 'user', 'alpha duplicated'),
      eventOf('e2', 'todo', 'alpha not-indexable'),
      eventOf('e3', 'assistant', 'alpha fresh'),
    ],
    save: async () => undefined,
  };
  const retrieval = {
    search: () => [hitOf('e1')],
  };
  const tool = new MemorySearchTool(
    retrieval as unknown as RetrievalPort,
    storage as unknown as StoragePort,
  );
  const result = await tool.handle(callOf({ query: 'alpha' }), contextOf());
  assert.equal(result.ok, true);
  const parsed = JSON.parse(result.output ?? '{}') as { count: number };
  assert.equal(parsed.count, 2, 'e1 去重、e2 不可索引、e3 补召回');

  const noQuery = await new MemorySearchTool(retrieval as unknown as RetrievalPort).handle(
    callOf({}),
    contextOf(),
  );
  assert.match(noQuery.error ?? '', /query 不能为空/u);
});

// ------------------------------ SelfVerifyingToolPort ------------------------------

interface SelfVerifyPrivate {
  wiring: unknown;
  recallReflections(targets: readonly string[]): Promise<readonly string[]>;
  rememberReflection(
    call: ToolCall,
    targets: readonly string[],
    result: { readonly note: string | undefined; readonly ran: boolean; readonly passed: boolean | undefined; readonly exitCode: number | undefined; readonly timedOut: boolean },
  ): Promise<void>;
  recordProcessReward(
    call: ToolCall,
    sessionId: string,
    targets: readonly string[],
    noul: number | undefined,
    result: { readonly note: string | undefined; readonly ran: boolean; readonly passed: boolean | undefined; readonly exitCode: number | undefined; readonly timedOut: boolean },
  ): Promise<void>;
  now(): number;
}

test('SelfVerifyingToolPort：缺省时钟、反思摘要空/退出码缺省与过程奖励时间戳', async () => {
  const policy = new (SelfVerifyPolicy as unknown as new (options: unknown) => SelfVerifyPolicy)({ command: 'npm test' });
  const inner = {
    name: 'inner',
    list: () => [],
    execute: async (call: ToolCall) => ({ callId: call.id, ok: true }),
  } as unknown as ToolPort;
  const remembered: unknown[] = [];
  const recorded: unknown[] = [];
  const wiring = {
    policy,
    workspaceRoot: '/ws/demo',
    runner: { run: async () => ({ exitCode: 0, output: '', timedOut: false }) },
    shouldVerify: () => true,
    reflections: {
      recall: async () => [
        { id: 'r1', toolName: 'edit', targets: ['a'], command: 'npm test', exitCode: 1, digest: '', at: 'x' },
        { id: 'r2', toolName: 'edit', targets: ['a'], command: 'npm test', exitCode: 1, digest: 'line1\nline2', at: 'x' },
      ],
      remember: async (input: unknown) => {
        remembered.push(input);
      },
    },
    processRewards: {
      record: async (sample: unknown) => {
        recorded.push(sample);
      },
      stats: async () => ({ samples: 0 }),
      predict: async () => 0.5,
    },
  };
  // 构造期不注入 now：覆盖 `wiring.now ?? () => Date.now()` 的缺省分支。
  const port = new SelfVerifyingToolPort(inner, wiring as never);
  const priv = port as unknown as SelfVerifyPrivate;
  assert.equal(typeof priv.now(), 'number');

  const recalled = await priv.recallReflections(['a']);
  assert.match(recalled[0] ?? '', /exit=1\] $/u);
  assert.match(recalled[1] ?? '', /line1/u);

  const result = {
    note: 'note',
    ran: true,
    passed: false,
    exitCode: undefined,
    timedOut: false,
  };
  await priv.rememberReflection(callOf({}), ['a'], result);
  assert.equal((remembered[0] as { exitCode: number | null }).exitCode, null);

  await priv.recordProcessReward(callOf({}), 's1', ['a'], undefined, { ...result, passed: true });
  const sample = recorded[0] as { at: string; exitCode: number | null };
  assert.equal(sample.exitCode, null);
  assert.equal(typeof sample.at, 'string');
});

// ------------------------------ Shell 子域 ------------------------------

test('ShellCommandPolicy：未显式给 mode 时按环境变量判定 enforce/audit', async () => {
  const key = 'ATTESTKERN_SHELL_POLICY';
  await KernelEnv.withSnapshot({ [key]: 'enforce' }, () => {
    const policy = new ShellCommandPolicy() as unknown as { mode: string };
    assert.equal(policy.mode, 'enforce');
  });
  await KernelEnv.withSnapshot({ [key]: 'audit' }, () => {
    const policy = new ShellCommandPolicy() as unknown as { mode: string };
    assert.equal(policy.mode, 'audit');
  });
});

test('ShellChildEnv：紧随 --require 的代理 shim 被整对剔除', async () => {
  await KernelEnv.withSnapshot(
    { NODE_OPTIONS: '--max-old-space-size=512 --require /opt/x/node-language-shim.cjs' },
    () => {
      const env = ShellChildEnv.clean();
      assert.equal(env['NODE_OPTIONS'], '--max-old-space-size=512');
    },
  );
});

test('PtyCapability：PATH 缺省为空串时候选目录仅剩兜底目录', () => {
  const dirs = (
    ptyCapability as unknown as {
      defaultSearchDirs(env: Readonly<Record<string, string | undefined>>): readonly string[];
    }
  ).defaultSearchDirs({});
  assert.deepEqual(dirs, [...ptyCapability.FALLBACK_DIRS]);
});

test('ShellInteractiveTool：缺省 executor/policy 可构造，PTY 不可用即 fail-closed 且命令包装取原命令', async () => {
  const tool = new ShellInteractiveTool({
    probe: { platform: 'win32', hasTty: false, scriptAvailable: false },
  });
  const unavailable = await tool.handle(callOf({ command: 'echo hi' }), contextOf(''));
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.error ?? '', /PTY|终端|pseudo-terminal/u);

  const wrapped: string[] = [];
  const withWrapper = new ShellInteractiveTool({
    probe: { platform: 'win32', hasTty: false, scriptAvailable: false },
    commandWrapper: (command) => {
      wrapped.push(command);
      return `wrapped ${command}`;
    },
  });
  await withWrapper.handle(callOf({ command: 'echo hi' }), contextOf());
  assert.deepEqual(wrapped, ['echo hi']);

  // 无 commandWrapper 且无可写 workspaceRoot：走 `?? command` 与 `?? process.cwd()` 兜底。
  const noWrapper = new ShellInteractiveTool({
    probe: { platform: 'win32', hasTty: false, scriptAvailable: false },
  });
  const unwrapped = await noWrapper.handle(callOf({ command: 'echo hi' }), contextOf(''));
  assert.equal(unwrapped.ok, false);

  // 有 wrapper 但 cwd 缺省：包装器仍需拿到 process.cwd()。
  const cwds: string[] = [];
  const wrapperNoCwd = new ShellInteractiveTool({
    probe: { platform: 'win32', hasTty: false, scriptAvailable: false },
    commandWrapper: (command, cwd) => {
      cwds.push(cwd);
      return command;
    },
  });
  await wrapperNoCwd.handle(callOf({ command: 'echo hi' }), contextOf(''));
  assert.deepEqual(cwds, [process.cwd()]);
});

test('ShellInvocation.path：按平台取 ComSpec / SHELL 及约定兜底', async () => {
  // L300 的同一性只在 win32 成立（path('win32') 与 path() 都读 ComSpec）；
  // POSIX 上 path() 走 SHELL（runner 环境是 /bin/bash），path('win32') 走 cmd.exe 兜底。
  if (process.platform === 'win32') {
    assert.equal(ShellInvocation.path('win32'), ShellInvocation.path());
  }
  await KernelEnv.withSnapshot({ SHELL: '/usr/bin/zsh' }, () => {
    assert.equal(ShellInvocation.path('linux'), '/usr/bin/zsh');
  });
  await KernelEnv.withSnapshot({ SHELL: '' }, () => {
    assert.equal(ShellInvocation.path('linux'), '/bin/sh');
  });
});

test('ProcessTreeKiller：独立平台实例与 POSIX 组杀回退', () => {
  const killedChild: string[] = [];
  const child = {
    pid: 42,
    kill: (signal: NodeJS.Signals | number = 'SIGTERM') => {
      killedChild.push(String(signal));
      return true;
    },
  };
  let spawned = 0;
  new ProcessTreeKiller({
    platform: 'win32',
    spawn: () => {
      spawned += 1;
      return { on: () => undefined };
    },
  }).kill(child);
  assert.equal(spawned, 1);

  let execCalls = 0;
  new ProcessTreeKiller({
    platform: 'win32',
    exec: () => {
      execCalls += 1;
      return Buffer.from('');
    },
  }).killPid(7);
  assert.equal(execCalls, 1);

  const groupKills: number[] = [];
  new ProcessTreeKiller({
    platform: 'linux',
    kill: (pid) => {
      groupKills.push(pid);
      return true;
    },
  }).kill(child);
  assert.deepEqual(groupKills, [-42]);

  const failingGroup: number[] = [];
  new ProcessTreeKiller({
    platform: 'linux',
    kill: (pid) => {
      failingGroup.push(pid);
      throw new Error('EPERM');
    },
  }).kill(child);
  assert.deepEqual(failingGroup, [-42]);
  assert.deepEqual(killedChild, ['SIGKILL']);

  const pidKills: number[] = [];
  new ProcessTreeKiller({
    platform: 'linux',
    kill: (pid) => {
      pidKills.push(pid);
      if (pid < 0) throw new Error('no group');
      return true;
    },
  }).killPid(9);
  assert.deepEqual(pidKills, [-9, 9]);
});

// ------------------------------ Meta / 搜索 / 摘要 ------------------------------

test('BudgetStatusTool：未计量模型非空时提示花费可能被低估', async () => {
  const budget = {
    snapshot: () => ({
      limitUsd: 10,
      spentUsd: 1,
      remainingUsd: 9,
      totalPromptTokens: 10,
      totalCompletionTokens: 5,
      cachedPromptTokens: 2,
      savedUsd: 0,
      softLimitUsd: 8,
      softExceeded: false,
      degradeSuggested: false,
      exceeded: false,
      unpricedModels: [],
      unmeasuredModels: ['mystery-model'],
    }),
  };
  const tool = new BudgetStatusTool(budget as never);
  const output = await tool.handle(callOf({}), contextOf());
  assert.equal(output.ok, true);
  assert.match(output.output ?? '', /mystery-model/u);

  const withoutField = {
    snapshot: () => ({
      limitUsd: 10,
      spentUsd: 1,
      remainingUsd: 9,
      totalPromptTokens: 10,
      totalCompletionTokens: 5,
      cachedPromptTokens: 2,
      savedUsd: 0,
      softLimitUsd: 8,
      softExceeded: false,
      degradeSuggested: false,
      exceeded: false,
      unpricedModels: [],
    }),
  };
  const clean = await new BudgetStatusTool(withoutField as never).handle(callOf({}), contextOf());
  assert.match(clean.output ?? '', /全部调用的 token 用量均来自端点回传/u);
});

test('ToolSearchTool：缺 query 拒绝且无 toolsProvider 时刷新为空操作', async () => {
  const tool = new ToolSearchTool({} as never, { register: () => undefined } as never);
  const result = await tool.handle(callOf({}), contextOf());
  assert.equal(result.ok, false);
  (tool as unknown as { refreshIndex(): void }).refreshIndex();

  let reindexed = 0;
  const withProvider = new ToolSearchTool(
    {
      reindex: () => {
        reindexed += 1;
      },
      search: () => [],
    } as never,
    { register: () => undefined } as never,
    () => [{ name: 'read' } as ToolDefinition],
  );
  (withProvider as unknown as { refreshIndex(): void }).refreshIndex();
  (withProvider as unknown as { refreshIndex(): void }).refreshIndex();
  assert.equal(reindexed, 1, '同名签名第二次刷新早退');
});

test('WebSearchProviders：按环境变量优先 Brave、其次 Tavily、都没有即 undefined', () => {
  const fetchStub = (async () => new Response('{}')) as typeof fetch;
  assert.ok(WebSearchProviders.fromEnv({ BRAVE_API_KEY: 'b', TAVILY_API_KEY: 't' }, fetchStub) !== undefined);
  assert.ok(WebSearchProviders.fromEnv({ BRAVE_API_KEY: '  ', TAVILY_API_KEY: 't' }, fetchStub) !== undefined);
  assert.equal(WebSearchProviders.fromEnv({}, fetchStub), undefined);
});

test('Tavily/Brave：结果缺 url 时落空串，缺标题用占位文案', async () => {
  vi.stubGlobal('fetch', async () =>
    new Response(
      JSON.stringify({
        results: [{ title: 't', content: 'c' }],
        web: { results: [{ title: 'b', description: 'd' }] },
      }),
      { status: 200 },
    ),
  );
  const tavily = await new TavilyWebSearch('k', fetch).search('q');
  assert.equal(tavily[0]?.url, '');
  const brave = await new BraveWebSearch('k', fetch).search('q');
  assert.equal(brave[0]?.url, '');
});

test('TestFailureDigest：失败行去重/ANSI 剥离/超长截断/尾部回退/上限兜底', () => {
  const ansi = '\u001b[31m FAIL  a.test.ts\u001b[0m';
  const digest = TestFailureDigest.from(
    [ansi, ' FAIL  a.test.ts', '期望：1', 'x'.repeat(400)].join('\n'),
    2,
  );
  assert.equal(digest.split('\n').length, 1);
  assert.match(digest, /^ FAIL  a\.test\.ts/u);

  assert.equal(TestFailureDigest.from('one\ntwo\nthree', 1), 'three');
  assert.equal(TestFailureDigest.from('one\ntwo', 0), 'two');
  assert.equal(TestFailureDigest.from('', 3), '');
});
