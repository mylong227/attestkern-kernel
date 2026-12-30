/**
 * 覆盖补测：`composition/tools/builtinTools.ts`（默认工具面装配，条件注册与两个装饰器）。
 *
 * 直接调用 `BuiltinTools.assemble`（生产路径同一入口），用 `ConfigFactory.build`
 * 产出的端口做种子；两轮装配分别覆盖「最小面」与「全开面」（workers / longTerm / budget /
 * LSP 全能力 / identity / extraTools / deferredTools / selfVerify）。
 *
 * 隔离：临时工作区内验证装配、只读查询和无效参数拒绝，不发起网络请求。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { BuiltinTools } from '../../../../src/kernel/composition/tools/builtinTools.ts';
import { WriteChecks } from '../../../../src/kernel/composition/tools/writeChecks.ts';
import { AgentTools } from '../../../../src/kernel/composition/tools/agentTools.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { SubagentPortSeed } from '../../../../src/contracts/ports/config/subagentPortSeed.ts';
import type { ExtraTool } from '../../../../src/contracts/ports/tool/extraTool.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { ToolDiscoveryPort } from '../../../../src/contracts/ports/tool/toolDiscoveryPort.ts';
import type { RetrievalPort } from '../../../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { ResolvedConfig } from '../../../../src/contracts/ports/config/resolvedConfig.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-h-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const stubModel: ModelPort = { name: 'stub', generate: async () => ({ text: 'ok' }) };

const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const configOf = (workspaceRoot: string, longTermMemoryScope?: string): ResolvedConfig =>
  KernelEnv.withSnapshot({ [ENV.home]: join(workspaceRoot, 'attestkern-home') }, () =>
    ConfigFactory.build({
      workspaceRoot,
      maxSteps: 1,
      ...(longTermMemoryScope === undefined ? {} : { longTermMemoryScope, memoryConsolidate: true }),
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: emptyTools,
    }),
  );

const seedOf = (config: ResolvedConfig, workspaceRoot: string): SubagentPortSeed =>
  ({
    model: config.model,
    storage: config.storage,
    events: config.events,
    sandbox: config.sandbox,
    approvals: config.approvals,
    escalation: config.escalation,
    elevatedSandbox: config.elevatedSandbox,
    spill: config.spill,
    spiller: config.spiller,
    workspaceRoot,
    maxSteps: 1,
    longTermMemory: config.longTermMemory,
    todo: config.todo,
    userResponder: config.userResponder,
    plan: config.plan,
    planMode: config.planMode ?? false,
    supervisor: undefined,
    subagent: { maxSteps: 2 },
    goalMaxIterations: 1,
  }) as unknown as SubagentPortSeed;

const discoveryOf = (): ToolDiscoveryPort => ({
  add: () => undefined,
  list: () => [],
  has: () => false,
});

const retrievalOf = (): RetrievalPort => ({
  name: 'retrieval-h',
  index: () => undefined,
  search: () => [],
  remove: () => 0,
  retainSession: () => undefined,
  releaseSession: () => undefined,
});

const lspOf = (): LspPort =>
  ({
    name: 'lsp-h',
    goToDefinition: async () => [],
    findReferences: async () => [],
    hover: async () => null,
    status: async () => ({ connected: false }),
    diagnostics: {
      call: async () => [],
    },
    symbols: {},
    codeActions: {},
    workspaceSymbols: {},
  }) as unknown as LspPort;

const extraToolOf = (name: string): ExtraTool =>
  ({
    definition: {
      name,
      description: `${name} 覆盖用`,
      parameters: { type: 'object', properties: {} },
    },
    handler: async () => ({ callId: 'extra', ok: true, output: 'extra' }),
  }) as unknown as ExtraTool;

test('配置记忆作用域时同时装配归并提取器', () => {
  const config = configOf(join(root, 'memory-scope'), 'tenant-a');
  assert.equal(config.longTermMemoryScope, 'tenant-a');
  assert.ok(config.memoryExtractor);
});

test('defaultTools：最小面（无 workers / longTerm / budget / LSP / extra / deferred）', () => {
  const workspaceRoot = join(root, 'minimal');
  const config = configOf(workspaceRoot);
  const seed = seedOf(config, workspaceRoot);
  const planning = {
    todo: config.todo,
    plan: config.plan,
    userResponder: config.userResponder,
    planMode: false,
    scratchpad: config.scratchpad,
  };
  const result = new BuiltinTools().assemble(seed, {
    ...planning, discovery: discoveryOf(), retrieval: retrievalOf(), longTermMemory: config.longTermMemory,
  });
  const names = result.registry.list().map((definition) => definition.name);
  assert.ok(names.includes('read_file'));
  assert.ok(names.includes('write_file'));
  assert.ok(names.includes('remember'), 'longTermMemory 在位时应注册长期记忆工具');
  assert.equal(names.some((name) => name === 'delegate'), false, '无 worker 时不得注册伪造委派');
  assert.equal(names.some((name) => name === 'go_to_definition'), false);
  assert.ok(names.includes('policy_eval'));
  assert.ok(names.includes('checkpoint'));
  assert.ok(result.port !== undefined);
});

test('defaultTools：全开面注册并通过同一入口分发，响应保持调用标识', async () => {
  const workspaceRoot = join(root, 'full');
  const config = configOf(workspaceRoot);
  const seed = {
    ...seedOf(config, workspaceRoot),
    planMode: true,
    media: config.mediaStack,
    limits: {
      tools: { shellConcurrency: 2, shellQueuePerSession: 3, shellQueueTotal: 4 },
    },
  } as unknown as SubagentPortSeed;
  const planning = {
    todo: config.todo,
    plan: config.plan,
    userResponder: config.userResponder,
    planMode: true,
    scratchpad: config.scratchpad,
  };
  const identity = { runtimeId: () => 'urn:agent:coverage' } as unknown as AgentIdentityPort;
  const costBudget = {
    spentUsd: 0,
    limitUsd: 10,
    shouldDegrade: false,
    usdOf: () => 0,
  } as never;
  const workers = AgentTools.demoWorkers();
  const result = KernelEnv.withSnapshot(
    { [ENV.home]: join(workspaceRoot, 'attestkern-home'), BRAVE_API_KEY: 'brave-key-h' },
    () => new BuiltinTools().assemble(seed, {
      ...planning, discovery: discoveryOf(), retrieval: retrievalOf(), longTermMemory: config.longTermMemory,
      workers, costBudget, lsp: lspOf(), identity,
    }, {
      extraTools: [extraToolOf('extra_h'), extraToolOf('web_fetch')],
      deferredTools: ['web_fetch'],
      verification: { policy: SelfVerifyPolicy.from({ command: 'node -e 0' }), verdictMode: 'shadow' },
    }),
  );
  const names = result.registry.list().map((definition) => definition.name);
  assert.ok(names.includes('delegate'), '有 worker 时必须注册委派工具');
  assert.ok(names.includes('budget_status'));
  assert.ok(names.includes('lsp_go_to_definition'));
  assert.ok(names.includes('lsp_find_references'));
  assert.ok(names.includes('lsp_hover'));
  assert.ok(names.includes('lsp_status'));
  assert.ok(names.includes('lsp_document_symbols'));
  assert.ok(names.includes('lsp_code_action'));
  assert.ok(names.includes('lsp_workspace_symbols'));
  assert.ok(names.includes('agent_identity'));
  assert.ok(names.includes('extra_h'));
  assert.ok(names.includes('web_search'), 'BRAVE_API_KEY 在位时应注册 web_search');
  assert.ok(names.includes('patch_candidates'), 'selfVerify 开启时注册多候选补丁');
  assert.ok(names.includes('workflow_memory'));
  const context = { sessionId: 'registry', workspaceRoot };
  assert.deepEqual(names, [
    'delegate', 'shell', 'shell_interactive', 'read_file', 'write_file', 'edit', 'list_dir', 'apply_patch',
    'grep', 'glob', 'web_search', 'browser_screenshot', 'browser_act', 'shell_job', 'run_code', 'spill_read',
    'sketch_write', 'subagent', 'run_goal', 'run_workflow', 'run_plan', 'todo_write', 'todo_read', 'ask_user',
    'plan_write', 'plan_present', 'plan_read', 'review_diff', 'tool_search', 'memory_search', 'remember',
    'recall', 'memory', 'scratchpad', 'budget_status', 'view_image', 'view_media', 'lsp_go_to_definition',
    'lsp_find_references', 'lsp_hover', 'lsp_status', 'lsp_diagnostics', 'lsp_document_symbols',
    'lsp_code_action', 'lsp_workspace_symbols', 'agent_identity', 'policy_eval', 'checkpoint', 'rollback',
    'patch_candidates', 'workflow_memory', 'extra_h', 'web_fetch',
  ]);
  assert.deepEqual(result.port.list().map(tool => tool.name), names);
  assert.deepEqual(result.port.listDirect?.().map(tool => tool.name), names.slice(0, -1));
  const override = await result.port.execute({ id: 'overridden', name: 'web_fetch', arguments: {} }, context);
  assert.equal(override.output, 'extra');
  const search = await result.port.execute({
    id: 'find-extra', name: 'tool_search', arguments: { query: 'extra_h' },
  }, context);
  assert.equal(search.ok, true);
  assert.match(String(search.output), /extra_h 覆盖用/u);
  const position = { file: 'missing.ts', line: 1, character: 1 };
  const cases: Readonly<Record<string, Record<string, unknown>>> = {
    delegate: { worker: 'missing', task: '' }, edit: { path: 'missing', old_string: 'a', new_string: 'b' },
    list_dir: { path: '.' }, apply_patch: { patch: 'invalid' }, grep: { pattern: '' }, glob: { pattern: '' },
    browser_screenshot: { url: '' }, browser_act: { action: 'invalid' },
    shell_job: { action: 'invalid' }, run_code: { code: '' }, spill_read: { id: 'missing' },
    sketch_write: { name: '', content: '' }, subagent: { task: '' }, run_goal: { goal: '' },
    run_workflow: {}, run_plan: {}, todo_write: { todos: [] }, todo_read: {}, ask_user: { questions: [] },
    plan_write: { steps: [] }, plan_read: {}, plan_present: {}, review_diff: { diff: '', goal: '' },
    scratchpad: { action: 'invalid' }, budget_status: {}, view_image: { path: 'missing.png' },
    view_media: { path: 'missing.gif' }, lsp_go_to_definition: position, lsp_find_references: position,
    lsp_hover: position, lsp_status: {}, lsp_document_symbols: { file: position.file },
    agent_identity: { operation: 'invalid' }, policy_eval: { facts: {}, rules: [] },
    patch_candidates: { candidates: [] }, workflow_memory: { action: 'invalid', task: '' },
  };
  for (const [name, args] of Object.entries(cases)) {
    const id = `registry-${name}`;
    const resultOfCall = await result.registry.execute({ id, name, arguments: args }, context);
    assert.equal(resultOfCall.callId, id);
    assert.doesNotMatch(resultOfCall.error ?? '', /未知工具|缺少必填参数|类型不符/, name);
    if (['run_plan', 'delegate', 'edit', 'view_image', 'view_media', 'patch_candidates'].includes(name)) {
      assert.equal(resultOfCall.ok, false, name);
    }
    if (['todo_read', 'plan_read', 'policy_eval'].includes(name)) assert.equal(resultOfCall.ok, true, name);
  }
});

test('withPostWriteDiagnostics：无 diagnostics 能力时原样返回内层端口', () => {
  const inner = emptyTools;
  const passthrough = WriteChecks.withPostWriteDiagnostics(
    inner,
    { name: 'lsp-no-diag' } as unknown as LspPort,
    root,
  );
  assert.equal(passthrough, inner);
  const wrapped = WriteChecks.withPostWriteDiagnostics(inner, lspOf(), root);
  assert.notEqual(wrapped, inner);
});

test('withSelfVerify：装配装饰器且不改变端口名；无 mutation 时执行仍走内层', async () => {
  const inner: ToolPort = {
    name: 'inner-h',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'inner' }),
  };
  const decorated = WriteChecks.withSelfVerify(inner, root, {
    policy: SelfVerifyPolicy.from({ command: 'node -e 0' }),
    runner: { run: async () => ({ exitCode: 0, output: '', timedOut: false }) },
  });
  assert.equal(decorated.name, inner.name);
  const result = await decorated.execute(
    { id: 'call-1', name: 'list_dir', arguments: { path: 'src' } },
    {} as never,
  );
  assert.equal(result.ok, true);
});

test('withSelfVerify：写源码后跑受限测试并把假完成探测结果回灌', async () => {
  const runs: string[] = [];
  const inner: ToolPort = {
    name: 'writer-h',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'written' }),
  };
  const decorated = WriteChecks.withSelfVerify(inner, join(root, 'self-verify'), {
    policy: SelfVerifyPolicy.from({ command: 'node -e 0', cooldownMs: 60_000 }),
    runner: {
      run: async (...args) => {
        runs.push(args[0]);
        return { exitCode: 0, output: 'all tests passed', timedOut: false, attemptId: args[6]! };
      },
    },
  });
  const context = { sessionId: 'session-h', workspaceRoot: root, cwd: root } as never;
  const withPlaceholder = await decorated.execute(
    {
      id: 'call-h-1',
      name: 'write_file',
      arguments: { path: join(root, 'src', 'x.ts'), content: '// TODO: implement' },
    },
    context,
  );
  assert.ok(withPlaceholder.ok);
  assert.ok((withPlaceholder.output ?? '').includes('[自验证·假完成探测]'));
  assert.equal(runs.length, 1, '首次写源码后必须真的跑一次受限测试');

  const clean = await decorated.execute(
    {
      id: 'call-h-2',
      name: 'write_file',
      arguments: { path: join(root, 'src', 'y.ts'), content: 'export const y = 1;' },
    },
    context,
  );
  assert.equal(clean.output, 'written', '无占用标记且冷却中 ⇒ 无回灌，原样返回');
});

test('withPostWriteDiagnostics：写源码后取诊断（shouldCheck / diagnostics 闭包被执行）', async () => {
  const calls: string[] = [];
  const inner: ToolPort = {
    name: 'writer-diag',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'written' }),
  };
  const lsp = {
    name: 'lsp-diag',
    diagnostics: {
      call: async (_port: unknown, file: string) => {
        calls.push(file);
        return { file, diagnostics: [] };
      },
    },
  } as unknown as LspPort;
  const wrapped = WriteChecks.withPostWriteDiagnostics(inner, lsp, root);
  const result = await wrapped.execute(
    {
      id: 'call-diag',
      name: 'write_file',
      arguments: { path: join(root, 'src', 'z.ts'), content: 'export const z = 1;' },
    },
    {} as never,
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]?.endsWith('z.ts'));
});
