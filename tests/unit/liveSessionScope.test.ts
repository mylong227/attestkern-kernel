import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
import { CompositeLiveView } from '../../src/kernel/adapters/live/compositeLiveView.ts';
import type { ModelOutput, ModelPort, ModelRequest, StreamCallbacks, ToolInputDelta } from '../../src/contracts/ports/model/model.ts';
import type { ToolInputSink } from '../../src/contracts/ports/tool/toolInputSink.ts';

class ConcurrentStreamModel implements ModelPort {
  public readonly name = 'scoped-stream-test';
  private started = 0;
  private release!: () => void;
  private readonly gate = new Promise<void>((resolve) => { this.release = resolve; });

  public async generate(): Promise<ModelOutput> { return { text: 'non-stream' }; }

  public async stream(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput> {
    if (++this.started === 2) this.release();
    await this.gate;
    const text = String(request.messages.filter((message) => message.role === 'user').at(-1)?.content);
    callbacks.onText(text);
    callbacks.onToolInput?.({ sessionId: 'model-forged-owner', id: 'same-call', name: 'preview', partialJson: text });
    return { text };
  }
}

class ScopeRecorder implements ToolInputSink {
  public readonly name = 'scope-recorder';
  public readonly texts: { text: string; sessionId: string | undefined }[] = [];
  public readonly tools: ToolInputDelta[] = [];
  public onTextDelta(text: string, sessionId?: string): void { this.texts.push({ text, sessionId }); }
  public onToolInput(delta: ToolInputDelta): void { this.tools.push(delta); }
}

test('并发真实 Agent 的文本和工具增量经组合视图保留执行会话，模型不能伪造归属', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kernel-live-scope-'));
  const recorder = new ScopeRecorder();
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot: root, model: new ConcurrentStreamModel(), maxSteps: 1,
    storage: new MemoryStorage(), approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(), live: new CompositeLiveView([recorder]),
  }));
  try {
    const agent = new Agent(runtime);
    await Promise.all([agent.resume('sess_scope_A', 'A'), agent.resume('sess_scope_B', 'B')]);
    assert.deepEqual(new Map(recorder.texts.map((item) => [item.sessionId, item.text])), new Map([['sess_scope_A', 'A'], ['sess_scope_B', 'B']]));
    assert.deepEqual(new Map(recorder.tools.map((item) => [item.sessionId, item.partialJson])), new Map([['sess_scope_A', 'A'], ['sess_scope_B', 'B']]));
  } finally {
    await runtime.dispose?.();
  }
});
