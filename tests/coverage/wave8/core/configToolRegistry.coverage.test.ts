/**
 * wave8 / core：`ConfigToolRegistry` 的条件装配分支与装饰器探针盲区。
 *
 * 只装配、不执行真实副作用工具；被调用的两个 handler 分别是「空命令的交互 shell」
 * 与「LSP 能力桩」，都不起子进程 / 不联网。临时目录前缀 `attestkern-cov-aa-`。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { ConfigToolRegistry } from '../../../../src/kernel/config/configToolRegistry.ts';
import { ENV, KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { SelfVerifyPolicy } from '../../../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { SubagentPortSeed } from '../../../../src/contracts/ports/config/subagentPortSeed.ts';
import type { LspPort } from '../../../../src/contracts/ports/tool/lsp/lspPort.ts';
import type { ToolDiscoveryPort } from '../../../../src/contracts/ports/tool/toolDiscoveryPort.ts';
import type { RetrievalPort } from '../../../../src/contracts/ports/retrieval/retrievalPort.ts';
import type { ResolvedConfig } from '../../../../src/contracts/ports/config/resolvedConfig.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-aa-tools-'));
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

const configOf = (workspaceRoot: string): ResolvedConfig =>
  KernelEnv.withSnapshot({ [ENV.home]: join(workspaceRoot, 'attestkern-home') }, () =>
    ConfigFactory.build({
      workspaceRoot,
      maxSteps: 1,
      model: stubModel,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools: emptyTools,
    }),
  );

/** 最小种子（刻意**不**给 planMode，覆盖 `?? false` 缺省）。 */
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
  name: 'retrieval-aa',
  index: () => undefined,
  search: () => [],
  remove: () => 0,
  retainSession: () => undefined,
  releaseSession: () => undefined,
});

/** LSP 端口桩：四个可选能力全部在位，handler 可被调用。 */
const lspOf = (): LspPort => {
  const diagnosticsCalls: string[] = [];
  return {
    name: 'lsp-aa',
    goToDefinition: async () => [],
    findReferences: async () => [],
    hover: async () => null,
    status: async () => ({ connected: false }),
    diagnostics: {
      call: async (_port: unknown, file: string) => {
        diagnosticsCalls.push(file);
        return { file, diagnostics: [] };
      },
    },
    symbols: { call: async () => [] },
    codeActions: { call: async () => [] },
    workspaceSymbols: { call: async () => [] },
  } as unknown as LspPort;
};

test('defaultTools：缺 planMode / 无 diagnostics 的 LSP ⇒ 条件注册不抛（缺省 false）', () => {
  const workspaceRoot = join(root, 'minimal');
  const config = configOf(workspaceRoot);
  const result = ConfigToolRegistry.defaultTools(
    seedOf(config, workspaceRoot),
    undefined,
    undefined,
    {
      todo: config.todo,
      plan: config.plan,
      userResponder: config.userResponder,
      planMode: false,
      scratchpad: config.scratchpad,
    },
    discoveryOf(),
    retrievalOf(),
    undefined,
    config.longTermMemory,
    undefined,
    { name: 'lsp-min' } as unknown as LspPort,
    undefined,
  );
  const names = result.registry.list().map((definition) => definition.name);
  assert.ok(names.includes('lsp_go_to_definition'));
  assert.equal(names.some((name) => name === 'lsp_diagnostics'), false, '无 diagnostics 能力时不得挂死工具');
});

test('defaultTools：LSP 全能力 ⇒ diagnostics/code_actions/workspace_symbols handler 均可调用', async () => {
  const workspaceRoot = join(root, 'full');
  const config = configOf(workspaceRoot);
  const lsp = lspOf();
  const result = ConfigToolRegistry.defaultTools(
    seedOf(config, workspaceRoot),
    undefined,
    undefined,
    {
      todo: config.todo,
      plan: config.plan,
      userResponder: config.userResponder,
      planMode: false,
      scratchpad: config.scratchpad,
    },
    discoveryOf(),
    retrievalOf(),
    undefined,
    config.longTermMemory,
    undefined,
    lsp,
    undefined,
  );
  const context = { sessionId: 'sess-aa', workspaceRoot, cwd: workspaceRoot } as never;
  const calls: readonly { readonly name: string; readonly args: Record<string, unknown> }[] = [
    { name: 'lsp_diagnostics', args: { file: join(workspaceRoot, 'src', 'a.ts') } },
    { name: 'lsp_code_action', args: { file: join(workspaceRoot, 'src', 'a.ts'), line: 1, character: 1 } },
    { name: 'lsp_workspace_symbols', args: { query: 'x' } },
  ];
  for (const item of calls) {
    const call = { id: `call-${item.name}`, name: item.name, arguments: item.args };
    const outcome = await result.port.execute(call as never, context);
    assert.equal(typeof outcome.ok, 'boolean', `${item.name} 必须返回结构化结果（不抛）`);
  }
});

test('registerCoreTools：空命令的交互 shell handler 可调用且返回失败（不起进程）', async () => {
  const workspaceRoot = join(root, 'shell');
  const config = configOf(workspaceRoot);
  const result = ConfigToolRegistry.defaultTools(
    seedOf(config, workspaceRoot),
    undefined,
    undefined,
    {
      todo: config.todo,
      plan: config.plan,
      userResponder: config.userResponder,
      planMode: false,
      scratchpad: config.scratchpad,
    },
    discoveryOf(),
    retrievalOf(),
    undefined,
    config.longTermMemory,
    undefined,
    undefined,
    undefined,
  );
  const context = { sessionId: 'sess-aa', workspaceRoot, cwd: workspaceRoot } as never;
  const outcome = await result.port.execute(
    { id: 'call-aa', name: 'shell_interactive', arguments: { command: '' } } as never,
    context,
  );
  assert.equal(outcome.ok, false);
  assert.match(outcome.error ?? '', /命令为空/u);
});

test('withSelfVerify：写源码但缺 content ⇒ 假完成探针直接放行（undefined 分支）', async () => {
  const inner: ToolPort = {
    name: 'writer-aa',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'written' }),
  };
  const decorated = ConfigToolRegistry.withSelfVerify(
    inner,
    SelfVerifyPolicy.from({ command: 'node -e 0', cooldownMs: 0 }),
    join(root, 'self-verify'),
    { run: async () => ({ exitCode: 0, output: 'ok', timedOut: false }) } as never,
  );
  const outcome = await decorated.execute(
    { id: 'call-1', name: 'write_file', arguments: { path: join(root, 'self-verify', 'src', 'a.ts') } },
    { sessionId: 'sess-aa', workspaceRoot: join(root, 'self-verify'), cwd: root } as never,
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.output, 'written', '缺 content 的写入不触发假完成回灌');
});

test('withSelfVerify：注入 verdictTrace + 占位符内容 ⇒ 假完成回灌（可选字段 true 分支）', async () => {
  const records: unknown[] = [];
  const inner: ToolPort = {
    name: 'writer-trace',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'written' }),
  };
  const decorated = ConfigToolRegistry.withSelfVerify(
    inner,
    SelfVerifyPolicy.from({ command: 'node -e 0', cooldownMs: 0 }),
    join(root, 'trace-verify'),
    { run: async () => ({ exitCode: 0, output: 'ok', timedOut: false }) } as never,
    undefined,
    'shadow',
    {
      record: (entry: unknown) => {
        records.push(entry);
      },
    } as never,
  );
  const outcome = await decorated.execute(
    {
      id: 'call-3',
      name: 'write_file',
      arguments: {
        path: join(root, 'trace-verify', 'src', 'c.ts'),
        content: '// TODO: implement this',
      },
    },
    { sessionId: 'sess-aa', workspaceRoot: join(root, 'trace-verify'), cwd: root } as never,
  );
  assert.ok((outcome.output ?? '').includes('未完成标记'), '占位符产物必须回灌假完成提示');
  assert.ok(records.length >= 1, 'verdictTrace 注入后必须真的收到观测记录');
});

test('withSelfVerify：干净源码 ⇒ 假完成探针返回 undefined（无回灌）且 verdictTrace 缺省不接线', async () => {
  const inner: ToolPort = {
    name: 'writer-clean',
    list: () => [],
    execute: async (call) => ({ callId: call.id, ok: true, output: 'written' }),
  };
  const decorated = ConfigToolRegistry.withSelfVerify(
    inner,
    SelfVerifyPolicy.from({ command: 'node -e 0', cooldownMs: 0 }),
    join(root, 'clean-verify'),
    { run: async () => ({ exitCode: 0, output: 'ok', timedOut: false }) } as never,
  );
  const outcome = await decorated.execute(
    {
      id: 'call-2',
      name: 'write_file',
      arguments: { path: join(root, 'clean-verify', 'src', 'b.ts'), content: 'export const b = 1;' },
    },
    { sessionId: 'sess-aa', workspaceRoot: join(root, 'clean-verify'), cwd: root } as never,
  );
  assert.equal(outcome.output, 'written');
  assert.equal((outcome.output ?? '').includes('未完成标记'), false);
});
