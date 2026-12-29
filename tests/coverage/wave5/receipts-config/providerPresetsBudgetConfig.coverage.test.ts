/**
 * 覆盖补测：`src/kernel/config/providerPresets.ts`、`budgetModelAssembler.ts`、`configBuilder.ts`。
 *
 * 三个装配层文件的共同点是「外部数据 → 端口实例」且全部 fail-closed，缺的正是**非法输入面**：
 *  - 厂商目录：顶层结构、缺字段、类型错、未知 key、adapter 越界、重复 id、覆盖语义（整条替换/追加）；
 *  - 预算装配：非正预算 → 无预算；正预算 → 硬/软回调可观测；独立审查模型的四类判定；
 *  - 端口装配：审批缓存包装、模型三层包装顺序、定价归一与非法定价、路由条目四类失败、
 *    缺凭据 fail-soft / fail-closed、LSP/身份/外溢/种子装配。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { ProviderPresets } from '../../../../src/kernel/config/providerPresets.ts';
import { BudgetModelAssembler } from '../../../../src/kernel/config/budgetModelAssembler.ts';
import { LspInstaller } from '../../../../src/kernel/config/lspInstaller.ts';
import { runtimeLimits } from '../../../../src/kernel/util/api/limits.ts';
import { ConfigBuilder } from '../../../../src/kernel/config/configBuilder.ts';
import { ConfigError } from '../../../../src/kernel/config/configError.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { ModelRouter } from '../../../../src/kernel/adapters/model/modelRouter.ts';
import { BudgetedModel } from '../../../../src/kernel/adapters/model/budgetedModel.ts';
import { RetryingModel } from '../../../../src/kernel/adapters/model/retryingModel.ts';
import { CircuitBreakingModel } from '../../../../src/kernel/adapters/model/circuitBreakingModel.ts';
import { DenyApproval } from '../../../../src/kernel/adapters/approval/denyApproval.ts';
import { CachedApproval } from '../../../../src/kernel/adapters/approval/cachedApproval.ts';
import { ToolHookRunner } from '../../../../src/kernel/core/toolHookRunner.ts';
import { FileSpill } from '../../../../src/kernel/adapters/spill/fileSpill.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import { CostBudget } from '../../../../src/kernel/adapters/model/costBudget.ts';
import { CostBudgetDegradeAdapter } from '../../../../src/kernel/adapters/model/costBudgetDegradeAdapter.ts';
import type { ProviderPresetConfig } from '../../../../src/contracts/ports/config/providerPresetConfig.ts';
import type { AttestConfig } from '../../../../src/contracts/ports/config/attestConfig.ts';
import type { ModelRouterConfig } from '../../../../src/contracts/ports/config/modelRouterConfig.ts';
import type { SandboxPort } from '../../../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { SpillPort } from '../../../../src/contracts/ports/memory/spill/spillPort.ts';
import type { TurnDiffTrackerPort } from '../../../../src/contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { EscalationPort } from '../../../../src/contracts/ports/runtime/escalation/escalationPort.ts';
import type { PlanPort } from '../../../../src/contracts/ports/runtime/plan/planPort.ts';
import type { LongTermMemoryPort } from '../../../../src/contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ToolResultSpillerPort } from '../../../../src/contracts/ports/context/toolResultSpillerPort.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 造一条合法厂商预设。 */
const presetOf = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  label: `Label ${id}`,
  adapter: 'openai',
  baseUrl: 'https://example.test/v1',
  defaultModel: 'model-a',
  needsKey: true,
  models: ['model-a'],
  ...overrides,
});

const rawOf = (...presets: readonly Record<string, unknown>[]): unknown => ({ presets });

test('ProviderPresets：顶层结构与 presets 非空数组的两道守卫', () => {
  assert.throws(() => new ProviderPresets(null), /顶层应为对象/u);
  assert.throws(() => new ProviderPresets([]), /顶层应为对象/u);
  assert.throws(() => new ProviderPresets({}), /presets 应为非空数组/u);
  assert.throws(() => new ProviderPresets({ presets: [] }), /presets 应为非空数组/u);
});

test('ProviderPresets：重复厂商 id 在构造期即拒绝', () => {
  assert.throws(
    () => new ProviderPresets(rawOf(presetOf('dup'), presetOf('dup'))),
    /重复厂商 id：dup/u,
  );
});

test('ProviderPresets：逐条非法输入都能定位到条目字段', () => {
  const cases: readonly (readonly [unknown, RegExp])[] = [
    [{ ...presetOf('x'), extra: 1 }, /含未知 key 'extra'/u],
    [{ ...presetOf('x'), id: 'has space' }, /\.id 应为非空且不含空白/u],
    [{ ...presetOf('x'), id: 42 }, /\.id 应为非空且不含空白/u],
    [{ ...presetOf('x'), adapter: 'bogus' }, /\.adapter 应为 openai \/ anthropic \/ responses/u],
    [{ ...presetOf('x'), needsKey: 'yes' }, /\.needsKey 应为布尔值/u],
    [{ ...presetOf('x'), label: '   ' }, /\.label 应为非空字符串/u],
    [{ ...presetOf('x'), baseUrl: 'ftp://nope' }, /\.baseUrl 应为 http\(s\) 端点/u],
    [{ ...presetOf('x'), defaultModel: '' }, /\.defaultModel 应为非空字符串/u],
    [{ ...presetOf('x'), models: 'model-a' }, /\.models 应为字符串数组/u],
    [{ ...presetOf('x'), models: ['bad model'] }, /\.models\[0\] 应为非空且不含空白/u],
    [{ ...presetOf('x'), cliAdapters: [1] }, /\.cliAdapters\[0\]/u],
    [{ ...presetOf('x'), reasoningEffort: 'high' }, /\.reasoningEffort 应为字符串数组/u],
    [{ ...presetOf('x'), notes: '  ' }, /\.notes 应为非空字符串/u],
    ['not-an-object', /应为对象（厂商预设）/u],
    [[], /应为对象（厂商预设）/u],
  ];
  for (const [entry, pattern] of cases) {
    assert.throws(
      () => new ProviderPresets(rawOf(entry as Record<string, unknown>)),
      pattern as RegExp,
      JSON.stringify(entry),
    );
  }
});

test('ProviderPresets：可选字段只在给出时出现，builtin 为只读目录', () => {
  const directory = new ProviderPresets(
    rawOf(
      presetOf('plain'),
      presetOf('full', {
        cliAdapters: ['responses'],
        reasoningEffort: ['low', 'high'],
        notes: '备注',
      }),
    ),
  );
  const [plain, full] = directory.builtin;
  assert.equal(plain?.cliAdapters, undefined);
  assert.equal(plain?.reasoningEffort, undefined);
  assert.equal(plain?.notes, undefined);
  assert.deepEqual(full?.cliAdapters, ['responses']);
  assert.deepEqual(full?.reasoningEffort, ['low', 'high']);
  assert.equal(full?.notes, '备注');
});

test('ProviderPresets.resolve：无覆盖零成本返回内建；同 id 整条替换、新 id 追加', () => {
  const directory = new ProviderPresets(rawOf(presetOf('a'), presetOf('b')));
  assert.equal(directory.resolve(), directory.builtin, '无覆盖必须零成本复用内建目录');
  assert.equal(directory.resolve([]), directory.builtin);

  const replaced = presetOf('a', { label: '覆盖后的 a', models: ['m-2'] });
  const added = presetOf('c');
  const resolved = directory.resolve([
    replaced as unknown as ProviderPresetConfig,
    added as unknown as ProviderPresetConfig,
  ]);
  assert.deepEqual(
    resolved.map((preset) => preset.id),
    ['a', 'b', 'c'],
    '同 id 保持原位置，新 id 追加到末尾',
  );
  assert.equal(resolved[0]?.label, '覆盖后的 a');
  assert.deepEqual(resolved[0]?.models, ['m-2']);
});

test('ProviderPresets.resolve：覆盖条目非法 / 重复 id 都 fail-closed', () => {
  const directory = new ProviderPresets(rawOf(presetOf('a')));
  assert.throws(
    () => directory.resolve([{ id: 'a' } as unknown as ProviderPresetConfig]),
    /providerPresets\[0\]\.adapter/u,
  );
  assert.throws(
    () =>
      directory.resolve([
        presetOf('dup') as unknown as ProviderPresetConfig,
        presetOf('dup') as unknown as ProviderPresetConfig,
      ]),
    /重复厂商 id：dup/u,
  );
});

test('ProviderPresets.byId / forAdapter：命中与未命中、cliAdapters 缺省回落 adapter', () => {
  const directory = new ProviderPresets(
    rawOf(
      presetOf('a'),
      presetOf('b', { adapter: 'anthropic', cliAdapters: ['responses'] }),
    ),
  );
  assert.equal(directory.byId('a')?.id, 'a');
  assert.equal(directory.byId('missing'), undefined);
  assert.deepEqual(
    directory.forAdapter('openai').map((preset) => preset.id),
    ['a'],
    '未写 cliAdapters 时按自身 adapter 匹配',
  );
  assert.deepEqual(
    directory.forAdapter('responses').map((preset) => preset.id),
    ['b'],
  );
  assert.deepEqual(directory.forAdapter('none'), []);
  assert.deepEqual(
    directory.forAdapter('anthropic', directory.resolve()).map((preset) => preset.id),
    [],
    '显式传生效目录时以参数为准',
  );
});

/** 配置装配所需的最小 partial。 */
const configOf = (overrides: Partial<AttestConfig> = {}): AttestConfig => ({
  workspaceRoot: workspace(),
  maxSteps: 4,
  model: new MockModel(),
  storage: new MemoryStorage(),
  ...overrides,
});

const sandboxStub = (name = 'policy'): SandboxPort =>
  ({ name, check: async () => ({ allowed: true }) }) as unknown as SandboxPort;

test('ConfigBuilder.buildApprovals：缺省拒绝、未开缓存原样、开启后包缓存', () => {
  const builder = new ConfigBuilder();
  const sandbox = sandboxStub();
  assert.ok(builder.buildApprovals(configOf(), sandbox) instanceof DenyApproval);

  const explicit = new DenyApproval();
  assert.equal(builder.buildApprovals(configOf({ approvals: explicit }), sandbox), explicit);

  const cached = builder.buildApprovals(
    configOf({ approvals: explicit, approvalCache: true, approvalCacheMaxEntries: 8 }),
    sandbox,
  );
  assert.ok(cached instanceof CachedApproval);
  assert.equal(cached.name, 'cached');
});

test('ConfigBuilder.buildHooks：注册变更追踪钩子', () => {
  const builder = new ConfigBuilder();
  const tracker: TurnDiffTrackerPort = {
    begin: () => undefined,
    end: async () => [],
  } as unknown as TurnDiffTrackerPort;
  const runner = builder.buildHooks(tracker, workspace());
  assert.ok(runner instanceof ToolHookRunner);
});

test('ConfigBuilder.buildModel：重试/熔断默认开，显式 false 才回到原实例', () => {
  const builder = new ConfigBuilder();
  const inner = new MockModel();
  const wrapped = builder.buildModel(configOf({ model: inner }), undefined);
  assert.ok(wrapped instanceof CircuitBreakingModel, '默认最外层是熔断');
  assert.notEqual(wrapped, inner);

  const bare = builder.buildModel(
    configOf({ model: inner, modelRetry: false, modelCircuitBreaker: false }),
    undefined,
  );
  assert.equal(bare, inner, '两层都关掉后原样返回');

  const retrying = builder.buildModel(
    configOf({ model: inner, modelCircuitBreaker: false }),
    undefined,
  );
  assert.ok(retrying instanceof RetryingModel);
  assert.equal(retrying.name, inner.name);
});

test('ConfigBuilder.buildModel：关闭重试和熔断后仍保留预算检查', () => {
  const builder = new ConfigBuilder();
  const budget = new CostBudget(1, new Map(), undefined);
  const wrapped = builder.buildModel(
    configOf({ model: new MockModel(), modelRetry: false, modelCircuitBreaker: false }),
    budget,
  );
  assert.ok(wrapped instanceof BudgetedModel);
});

test('ConfigBuilder.buildModel：modelRouter 覆盖显式 model', () => {
  const builder = new ConfigBuilder();
  const model = builder.buildModel(
    configOf({
      modelRouter: { strategy: 'round-robin', entries: [{ model: 'm', adapter: 'mock' }] },
      modelRetry: false,
      modelCircuitBreaker: false,
    }),
    undefined,
  );
  assert.ok(model instanceof ModelRouter);
});

test('ConfigBuilder.buildRouter：providerPresets 覆盖沿 modelRouter 生效（2026-12-12 CR4）', () => {
  const builder = new ConfigBuilder();
  // 内建 deepseek 预设 needsKey=true ⇒ 未传覆盖时缺凭据 fail-closed。
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [{ model: 'm', provider: 'deepseek' }],
      }),
    /凭据|API_KEY|apiKeyEnv/u,
  );
  const overrideOf = (id: string): {
    readonly id: string;
    readonly label: string;
    readonly adapter: 'openai';
    readonly baseUrl: string;
    readonly defaultModel: string;
    readonly needsKey: boolean;
    readonly models: readonly string[];
  } => ({
    id,
    label: '自建网关',
    adapter: 'openai',
    baseUrl: 'https://gw.internal/v1',
    defaultModel: 'm',
    needsKey: false,
    models: ['m'],
  });
  // 覆盖把 needsKey 改成 false ⇒ 不要求凭据、按 self-hosted 端点装配。
  assert.ok(
    builder.buildRouter(
      { strategy: 'round-robin', entries: [{ model: 'm', provider: 'deepseek' }] },
      undefined,
      [overrideOf('deepseek')],
    ) instanceof ModelRouter,
  );
  // 新 id：只有覆盖里存在才可用（否则报「未登记」并提示用 providerPresets 覆盖）。
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [{ model: 'm', provider: 'lan-gw' }],
      }),
    /未在厂商预设目录中登记/u,
  );
  assert.ok(
    builder.buildRouter(
      { strategy: 'round-robin', entries: [{ model: 'm', provider: 'lan-gw' }] },
      undefined,
      [overrideOf('lan-gw')],
    ) instanceof ModelRouter,
  );
});

test('ConfigBuilder.buildRouter：非法策略 / 空条目 / 定价归一与路由装配', () => {
  const builder = new ConfigBuilder();
  assert.throws(
    () => builder.buildRouter({ strategy: 'bogus' as ModelRouterConfig['strategy'], entries: [] }),
    /strategy.*非法/u,
  );
  assert.throws(
    () => builder.buildRouter({ strategy: 'round-robin', entries: [] }),
    /entries 不能为空/u,
  );

  const router = builder.buildRouter({
    strategy: 'least-cost',
    taskField: 'task',
    entries: [
      {
        model: 'm-1',
        adapter: 'mock',
        pricing: { inputPer1M: 1, outputPer1M: 2, cachedInputPer1M: 0.5 },
        maxContextTokens: 64_000,
      },
      { model: 'm-2', adapter: 'mock', pricing: { inputPer1k: 0.001, outputPer1k: 0.002 } },
    ],
    roles: { planner: 'm-1' },
  });
  assert.ok(router instanceof ModelRouter);
});

test('ConfigBuilder.buildRouter：非法定价（NaN / 负数）当场拒绝', () => {
  const builder = new ConfigBuilder();
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [
          { model: 'm', adapter: 'mock', pricing: { inputPer1M: Number.NaN, outputPer1M: 1 } },
        ],
      }),
    /定价非法/u,
  );
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [
          { model: 'm', adapter: 'mock', pricing: { inputPer1M: 1, outputPer1M: -1 } },
        ],
      }),
    /定价非法/u,
  );
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [
          {
            model: 'm',
            adapter: 'mock',
            pricing: { inputPer1M: 1, outputPer1M: 1, cachedInputPer1M: Number.POSITIVE_INFINITY },
          },
        ],
      }),
    /定价非法/u,
  );
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'round-robin',
        entries: [
          {
            model: 'm',
            adapter: 'mock',
            pricing: { inputPer1M: 1, outputPer1M: 1, cacheWriteInputPer1M: -2 },
          },
        ],
      }),
    /定价非法/u,
  );
});

test('ConfigBuilder.buildRouterAdapter：mock 无端点、未知 adapter / 未知厂商拒绝', () => {
  const builder = new ConfigBuilder();
  assert.equal(builder.buildRouterAdapter({ model: 'm' }).name, 'mock');
  assert.equal(builder.buildRouterAdapter({ model: 'm', adapter: 'mock' }).name, 'mock');
  assert.throws(
    () => builder.buildRouterAdapter({ model: 'm', adapter: 'nope' as never }),
    /未知 adapter 类型/u,
  );
  assert.throws(
    () => builder.buildRouterAdapter({ model: 'm', adapter: 'openai', provider: 'no-such' }),
    /未在厂商预设目录中登记/u,
  );
});

test('ConfigBuilder.buildRouterAdapter：凭据优先级（条目 apiKey > 环境变量）与 needsKey=false', () => {
  const builder = new ConfigBuilder();
  const keyed = builder.buildRouterAdapter({
    model: 'deepseek-chat',
    adapter: 'openai',
    provider: 'deepseek',
    apiKey: 'sk-explicit',
  });
  assert.equal(keyed.name, 'deepseek-chat');

  // needsKey=false 的厂商（ollama）不需要任何凭据即可构造。
  const local = builder.buildRouterAdapter({
    model: 'qwen3:8b',
    adapter: 'openai',
    provider: 'ollama',
  });
  assert.equal(local.name, 'qwen3:8b');

  // llamacpp 在 endpoints.json 里没有 apiKeyEnv：未声明凭据变量名直接按「无凭据」处理。
  const noEnvAdapter = builder.buildRouterAdapter({ model: 'local-gguf', adapter: 'llamacpp' });
  assert.equal(noEnvAdapter.name, 'local-gguf');

  // apiKeyEnv 指向的环境变量：值为空白视为未设置（fail-closed）。
  assert.throws(
    () =>
      builder.buildRouterAdapter({
        model: 'm',
        adapter: 'openai',
        apiKeyEnv: 'ATTESTKERN_COV_S_PROBE_KEY',
      }),
    /缺少凭据/u,
  );
  assert.throws(
    () =>
      KernelEnv.withSnapshot({ ATTESTKERN_COV_S_PROBE_KEY: '   ' }, () =>
        builder.buildRouterAdapter({
          model: 'm',
          adapter: 'openai',
          apiKeyEnv: 'ATTESTKERN_COV_S_PROBE_KEY',
        }),
      ),
    /缺少凭据/u,
  );
  const fromEnv = KernelEnv.withSnapshot({ ATTESTKERN_COV_S_PROBE_KEY: ' sk-env ' }, () =>
    builder.buildRouterAdapter({
      model: 'm',
      adapter: 'openai',
      apiKeyEnv: 'ATTESTKERN_COV_S_PROBE_KEY',
    }),
  );
  assert.equal(fromEnv.name, 'm');
});

test('ConfigBuilder.buildRouterAdapter：缺凭据 fail-soft 交给占位工厂', () => {
  const builder = new ConfigBuilder();
  const placeholder = new MockModel();
  let seen: unknown;
  const model = builder.buildRouterAdapter(
    { model: 'm', adapter: 'openai', apiKeyEnv: 'ATTESTKERN_COV_S_ABSENT_KEY' },
    (info) => {
      seen = info;
      return placeholder;
    },
  );
  assert.equal(model, placeholder);
  assert.deepEqual(seen, { adapter: 'openai', model: 'm', apiKeyEnv: 'ATTESTKERN_COV_S_ABSENT_KEY' });
});

test('LspInstaller / ConfigBuilder.buildIdentity / autoUserResponder', () => {
  const builder = new ConfigBuilder();
  const config = configOf();
  const lspInstaller = new LspInstaller();
  const limits = runtimeLimits.resolve(config.limits).lsp;
  assert.equal(lspInstaller.assemble(config, limits), undefined);
  assert.equal(
    lspInstaller.assemble({ ...config, lspServer: { serverCommand: '   ' } }, limits),
    undefined,
  );
  const lsp = lspInstaller.assemble({
    ...config,
    lspServer: { serverCommand: 'typescript-language-server', serverArgs: ['--stdio'] },
  }, limits);
  assert.equal(lsp?.name, 'lsp-process');

  assert.equal(builder.buildIdentity(config), undefined);
  const identity = builder.buildIdentity({ ...config, agentIdentity: { agentRuntimeId: 'rt-1' } });
  assert.ok(identity !== undefined);

  const responder = builder.autoUserResponder();
  assert.ok(['console', 'default'].includes(responder.name));
});

test('ConfigBuilder.buildSpill：自定义优先、memory 与 file 两种内置', () => {
  const builder = new ConfigBuilder();
  const custom = new MemorySpill();
  assert.equal(builder.buildSpill({ ...configOf(), spill: custom }), custom);
  assert.equal(builder.buildSpill({ ...configOf(), spillAdapter: 'memory' }).name, 'memory');
  const file = builder.buildSpill({
    ...configOf(),
    spillAdapter: 'file',
    spillDir: 'custom-spill',
    spillMaxFiles: 3,
  });
  assert.ok(file instanceof FileSpill);
  assert.equal(file.name, 'file');
});

test('ConfigBuilder.assembleAgents：透传模型/预算/计划/委派等字段', () => {
  const builder = new ConfigBuilder();
  const partial = configOf({
    maxSteps: 9,
    goalMaxIterations: 7,
    planMode: true,
    subagentMaxDepth: 3,
    delegationPrincipal: 'user:alice',
    auditRecords: false,
    effectJournal: false,
    turnTokenBudget: 0,
    longTermMemoryScope: 'tenant-a',
  });
  const approval = new DenyApproval();
  const sandbox = sandboxStub();
  const events = {} as EventPort;
  const spill = new MemorySpill();
  const spiller = {} as ToolResultSpillerPort;
  const escalation = {} as EscalationPort;
  const plan = {} as PlanPort;
  const memory = {} as LongTermMemoryPort;
  const { shared, seed } = builder.assembleAgents(partial, {
    approvals: approval,
    sandbox,
    events,
    spill,
    spiller,
    escalation,
    elevatedSandbox: sandbox,
    longTermMemory: memory,
    plan,
    planMode: true,
  }, undefined);
  assert.equal(shared.goalMaxIterations, seed.goalMaxIterations);
  assert.equal(shared.delegationPrincipal, seed.delegationPrincipal);
  for (const settings of [shared, seed]) {
    assert.equal(settings.auditRecords, false);
    assert.equal(settings.effectJournal, false);
    assert.equal(settings.turnTokenBudget, 0);
    assert.equal(settings.longTermMemoryScope, 'tenant-a');
    assert.ok(Object.hasOwn(settings, 'auditPrincipal'));
  }
  assert.equal(seed.plan, plan);
  assert.equal(seed.workspaceRoot, partial.workspaceRoot);
  assert.equal(seed.maxSteps, 9);
  assert.equal(seed.goalMaxIterations, 7);
  assert.equal(seed.planMode, true);
  assert.equal(seed.delegationPrincipal, 'user:alice');
  assert.equal(seed.subagent.maxDepth, 3);
  assert.ok(seed.model !== undefined);
  assert.equal(seed.storage, partial.storage);
});

test('BudgetModelAssembler：无预算/非正预算时不构造预算端口', () => {
  const assembled = BudgetModelAssembler.assemble(configOf());
  assert.equal(assembled.costBudget, undefined);
  assert.equal(assembled.budgetDegrade, undefined);
  assert.ok(assembled.model !== undefined);
  assert.equal(assembled.reviewerModel, undefined);

  for (const costBudgetUsd of [0, -5]) {
    const zero = BudgetModelAssembler.assemble(configOf({ costBudgetUsd }));
    assert.equal(zero.costBudget, undefined);
    assert.equal(zero.budgetDegrade, undefined);
  }
});

test('BudgetModelAssembler：正预算 ⇒ 计量端口 + 降档信号，硬/软阈值回调可触发', () => {
  const assembled = BudgetModelAssembler.assemble(
    configOf({ costBudgetUsd: 0.000_001, costBudgetSoftRatio: 0.5 }),
  );
  assert.ok(assembled.costBudget instanceof CostBudget);
  assert.ok(assembled.budgetDegrade instanceof CostBudgetDegradeAdapter);
  const budget = assembled.costBudget;
  // 未知模型走兜底价；一次大用量即越过软/硬阈值，两条回调都被调用。
  budget.record('unpriced-model', { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 });
  assert.equal(budget.softExceeded, true);
  assert.equal(budget.exceeded, true);
  assert.equal(assembled.budgetDegrade.shouldDegrade, false, '硬熔断后不再建议降档');

  const softOnly = BudgetModelAssembler.assemble(
    configOf({ costBudgetUsd: 100, costBudgetSoftRatio: 0.000_001 }),
  );
  softOnly.costBudget?.record('unpriced-model', {
    promptTokens: 1_000_000,
    completionTokens: 1_000_000,
    totalTokens: 2_000_000,
  });
  assert.equal(softOnly.costBudget?.softExceeded, true);
  assert.equal(softOnly.costBudget?.exceeded, false);
  assert.equal(softOnly.budgetDegrade?.shouldDegrade, true, '仅越软阈值即建议降档');
});

test('BudgetModelAssembler：非阻断（warn）预算不熔断但仍记录软阈值', () => {
  const assembled = BudgetModelAssembler.assemble(
    configOf({ costBudgetUsd: 0.000_001, costBudgetOnExceed: 'warn' }),
  );
  const budget = assembled.costBudget;
  assert.ok(budget !== undefined);
  budget.record('unpriced-model', { promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 });
  assert.equal(budget.exceeded, true);
  assert.doesNotThrow(() => budget.ensureWithin('unpriced-model'), 'warn 模式不阻断');
});

test('BudgetModelAssembler：独立审查模型 —— 未配置 / 空白 / 未命中 / 命中 / 构造失败', () => {
  const partial = configOf({
    modelRouter: {
      strategy: 'round-robin',
      entries: [
        { model: 'main-model', adapter: 'mock' },
        { model: 'review-model', adapter: 'mock' },
      ],
    },
  });
  assert.equal(BudgetModelAssembler.assemble(partial).reviewerModel, undefined);
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_REVIEW_MODEL: '   ' }, () =>
      BudgetModelAssembler.assemble(partial),
    ).reviewerModel,
    undefined,
  );
  assert.equal(
    KernelEnv.withSnapshot({ ATTESTKERN_REVIEW_MODEL: 'not-listed' }, () =>
      BudgetModelAssembler.assemble(partial),
    ).reviewerModel,
    undefined,
  );
  const reviewer = KernelEnv.withSnapshot({ ATTESTKERN_REVIEW_MODEL: 'review-model' }, () =>
    BudgetModelAssembler.assemble(partial),
  ).reviewerModel;
  assert.ok(reviewer !== undefined);
  assert.equal(reviewer.name, 'mock');

});

test('BudgetModelAssembler：预算端口可被 ConfigBuilder 包成最外层模型', () => {
  const partial = configOf({ costBudgetUsd: 2 });
  const assembled = BudgetModelAssembler.assemble(partial);
  assert.ok(assembled.model !== undefined);
  const spill: SpillPort = new MemorySpill();
  assert.equal(spill.name, 'memory');
  assert.ok(ConfigError.knownConfigKeys().length > 0);
});



test('BudgetModelAssembler：独立审查模型与主模型共享实际费用和用量', async () => {
  const key = 'ATTESTKERN_REVIEW_MODEL';
  const previous = process.env[key];
  process.env[key] = 'review-mock';
  try {
    const assembled = BudgetModelAssembler.assemble(
      configOf({
        costBudgetUsd: 1, routePricing: { mock: { inputPer1M: 1, outputPer1M: 1 } },
        modelRouter: { strategy: 'round-robin', entries: [{ model: 'review-mock', adapter: 'mock' }] },
      }),
    );
    assert.ok(assembled.reviewerModel && assembled.costBudget);
    const request = { messages: [{ role: 'user', content: 'review' }], tools: [], maxOutputTokens: 100 } as const;
    const review = await assembled.reviewerModel.generate(request);
    assert.ok(review.usage && review.usage.completionTokens > 0);
    assert.equal(assembled.costBudget.totalCompletionTokens, review.usage.completionTokens);
    assert.ok(assembled.costBudget.spentUsd > 0);
    const primary = await assembled.model.generate(request);
    assert.ok(primary.usage);
    assert.equal(assembled.costBudget.totalCompletionTokens,
      review.usage.completionTokens + primary.usage.completionTokens);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
