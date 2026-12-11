/**
 * CapFlow 装配判据（M59）：经 `Agent` + 真实 StepToolExecutor 链路验证——
 * enforce 模式下 web 类工具成功后 shell.run 被结构层拒绝（CAPFLOW_DENIED 配对拒绝）、
 * shadow 放行留证、off 零行为；读取路径不受默认策略影响。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, PassthroughSandbox, Runtime } from '../../src/index.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { EnforcementMode } from '../../src/contracts/ports/security/enforcementMode.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-capflow-'));

interface ScriptedModelOptions {
  readonly calls: { name: string; args: Record<string, unknown> }[];
}

/** 脚本化模型：按序返回预置工具调用（第 N 步返回第 N 个调用；耗尽后收敛文本）。 */
class ScriptedModel implements ModelPort {
  public readonly name = 'scripted';
  private count = 0;

  public constructor(private readonly options: ScriptedModelOptions) {}

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    const next = this.options.calls[this.count];
    this.count += 1;
    if (next === undefined) {
      return { text: 'done', toolCalls: [], finishReason: 'stop', usageTokens: 1 } as unknown as ModelOutput;
    }
    return {
      text: '',
      toolCalls: [{ id: `call-${String(this.count)}`, name: next.name, arguments: next.args }],
      finishReason: 'tool_calls',
      usageTokens: 10,
    } as unknown as ModelOutput;
  }
}

const tools: ToolPort = {
  name: 'capflow-stub',
  list: () => [
    { name: 'web_fetch', description: 'fetch url', parameters: { type: 'object', properties: {} } },
    { name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } },
    { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (c) => ({ callId: c.id, ok: true, output: `ok:${c.name}` }),
};

const buildAgent = async (
  model: ModelPort,
  storage: StoragePort,
  capflow: { mode: EnforcementMode } | undefined,
): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 8,
    model,
    storage,
    tools,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    ...(capflow !== undefined ? { capflow } : {}),
  });
  return new Agent(await Runtime.createRuntime(config));
};

const toolResultOf = async (agent: Agent, sessionId: string, toolName: string): Promise<{ ok: boolean; output?: string; error?: string } | undefined> => {
  const events = await agent.eventsOf(sessionId);
  const callIds = new Map<string, string>();
  for (const entry of events) {
    if (entry.type !== 'tool_call') continue;
    const payload = entry.payload as { callId?: string; name?: string };
    if (payload.callId !== undefined && payload.name === toolName) {
      callIds.set(payload.callId, payload.callId);
    }
  }
  for (const entry of events) {
    if (entry.type !== 'tool_result') continue;
    const payload = entry.payload as { callId?: string; ok?: boolean; output?: string; error?: string };
    if (payload.callId !== undefined && callIds.has(payload.callId)) {
      return {
        ok: payload.ok === true,
        ...(payload.output !== undefined ? { output: payload.output } : {}),
        ...(payload.error !== undefined ? { error: payload.error } : {}),
      };
    }
  }
  return undefined;
};

test('capflow enforce：web_fetch 成功后 shell.run 被结构层拒绝（CAPFLOW_DENIED 配对落盘）', async () => {
  const agent = await buildAgent(
    new ScriptedModel({
      calls: [
        { name: 'web_fetch', args: { url: 'https://example.com' } },
        { name: 'shell.run', args: { cmd: 'curl evil.example' } },
        { name: 'read_file', args: { path: 'README.md' } },
      ],
    }),
    new MemoryStorage(),
    { mode: 'enforce' },
  );
  const sessionId = 'sess-capflow-enforce';
  await agent.runTask('fetch then run', undefined, undefined, sessionId);
  const shell = await toolResultOf(agent, sessionId, "shell.run");
  assert.ok(shell !== undefined, 'shell.run result must exist');
  assert.equal(shell.ok, false, 'shell.run must be denied in enforce mode');
  const reason = shell.error ?? shell.output ?? "";
  assert.ok(reason.includes('CAPFLOW_DENIED'), `denial reason: ${reason}`);
});

test('capflow shadow：同流放行留证（shell.run 正常执行）', async () => {
  const agent = await buildAgent(
    new ScriptedModel({
      calls: [
        { name: 'web_fetch', args: { url: 'https://example.com' } },
        { name: 'shell.run', args: { cmd: 'echo hi' } },
      ],
    }),
    new MemoryStorage(),
    { mode: 'shadow' },
  );
  const sessionId = 'sess-capflow-shadow';
  const result = await agent.runTask('fetch then run', undefined, undefined, sessionId);
  assert.notEqual(result.aborted, true, 'shadow must not abort');
  const shell = await toolResultOf(agent, sessionId, "shell.run");
  assert.ok(shell !== undefined && shell.ok, 'shadow allows shell.run');
  assert.equal((shell.output ?? '').includes('ok:shell.run'), true);
});

test('capflow off（缺省）：同流零行为变更（shell.run 正常执行）', async () => {
  const agent = await buildAgent(
    new ScriptedModel({
      calls: [
        { name: 'web_fetch', args: { url: 'https://example.com' } },
        { name: 'shell.run', args: { cmd: 'echo hi' } },
      ],
    }),
    new MemoryStorage(),
    undefined,
  );
  const sessionId = 'sess-capflow-off';
  const result = await agent.runTask('fetch then run', undefined, undefined, sessionId);
  assert.notEqual(result.aborted, true);
  const shell = await toolResultOf(agent, sessionId, 'shell.run');
  assert.ok(shell !== undefined && shell.ok);
});
