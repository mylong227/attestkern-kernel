/**
 * 覆盖率补测（wave2 / protocols-derive）：`SubagentOrchestrator` 深度/并发/取消/隔离工作树/轨迹。
 *
 * 全部本机：临时目录 + 内存端口 + 模型替身；不 spawn 外部命令、不出网。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import type { ModelOutput, ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { subagentRuntimeFactory } from '../../../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentTreePort } from '../../../../src/contracts/ports/subagent/subagentTreePort.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { SubagentOrchestrator } from '../../../../src/kernel/subagent/subagentOrchestrator.ts';
import { CANCELLED_BY_PARENT_MESSAGE } from '../../../../src/kernel/subagent/subagentTypes.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { AutoEscalation } from '../../../../src/kernel/adapters/escalation/autoEscalation.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import type { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';

/** 可手动放行的 Promise。 */
class Deferred<T> {
  public readonly promise: Promise<T>;
  public resolve!: (value: T) => void;
  public reject!: (error: unknown) => void;

  public constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

const waitFor = async (predicate: () => boolean, label = 'condition'): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
};

/** 记录保存调用的存储替身。 */
class RecordingStorage {
  public readonly saves: { readonly sessionId: string; readonly count: number }[] = [];
  public failSave = false;

  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    if (this.failSave) throw new Error('磁盘满');
    this.saves.push({ sessionId, count: events.length });
  }

  public async load(): Promise<readonly SessionEvent[]> {
    return [];
  }
}

/** 空工具端口。 */
const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

/** 模型替身：直接成功。 */
class AnsweringModel implements ModelPort {
  public readonly name = 'answering';
  public calls = 0;

  public async generate(): Promise<ModelOutput> {
    this.calls += 1;
    return { text: 'done', toolCalls: [], finishReason: 'stop' };
  }
}

/** 模型替身：第一次调用阻塞到外部放行，用于占满并发槽位。 */
class BlockingModel implements ModelPort {
  public readonly name = 'blocking';
  public readonly gate = new Deferred<void>();
  public entered = false;

  public async generate(): Promise<ModelOutput> {
    this.entered = true;
    await this.gate.promise;
    return { text: 'released', toolCalls: [], finishReason: 'stop' };
  }
}

/** 模型替身：恒抛错。 */
class FailingModel implements ModelPort {
  public readonly name = 'failing';

  public async generate(): Promise<ModelOutput> {
    throw new Error('上游 500');
  }
}

/** 模型替身：第一轮调用写文件工具，第二轮收尾。 */
class ToolCallingModel implements ModelPort {
  public readonly name = 'tool-calling';
  public calls = 0;

  public async generate(): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls === 1) {
      return {
        toolCalls: [{ id: 'call-1', name: 'write_probe', arguments: {} }],
        finishReason: 'tool_calls',
      };
    }
    return { text: 'done', toolCalls: [], finishReason: 'stop' };
  }
}

/** 工具端口替身：在子代工作区写一个文件（或删掉 .git 制造采集失败）。 */
class ProbeTools {
  public readonly name = 'probe-tools';
  public removeGit = false;

  public list(): readonly { readonly name: string; readonly description: string; readonly parameters: { readonly type: string } }[] {
    return [{ name: 'write_probe', description: '写探针', parameters: { type: 'object' } }];
  }

  public async execute(call: { readonly id: string }, context: { readonly workspaceRoot: string }): Promise<{
    readonly callId: string;
    readonly ok: boolean;
    readonly output: string;
  }> {
    writeFileSync(join(context.workspaceRoot, 'probe.txt'), 'written', 'utf8');
    if (this.removeGit) {
      rmSync(join(context.workspaceRoot, '.git'), { recursive: true, force: true });
      writeFileSync(join(context.workspaceRoot, '.git'), 'not-a-gitfile', 'utf8');
    }
    return { callId: call.id, ok: true, output: 'wrote' };
  }
}

/** 端口装配。 */
class PortsFixture {
  public readonly storage = new RecordingStorage();
  public model: ModelPort = new FailingModel();
  public tools: ToolPort = emptyTools;

  public constructor(public readonly workspaceRoot: string) {}

  public build(): SubagentExecutionPorts {
    return {
      childRuntime: subagentRuntimeFactory,
      model: this.model,
      tools: this.tools,
      storage: this.storage as unknown as MemoryStorage,
      events: new SilentEventPort(),
      sandbox: new PassthroughSandbox(),
      approvals: new AutoApproval(),
      escalation: new AutoEscalation(),
      elevatedSandbox: new PassthroughSandbox(),
      spill: new MemorySpill(),
      spiller: { apply: async (_tool: string, result: unknown) => result },
      workspaceRoot: this.workspaceRoot,
      maxSteps: 2,
      longTermMemory: {},
      goalMaxIterations: 1,
    } as unknown as SubagentExecutionPorts;
  }
}

/** 父子树替身。 */
class TreeFake implements SubagentTreePort {
  public readonly links: { readonly parent: string; readonly child: string; readonly callId?: string }[] = [];

  public link(parentSessionId: string, childSessionId: string, callId?: string): void {
    this.links.push({
      parent: parentSessionId,
      child: childSessionId,
      ...(callId !== undefined ? { callId } : {}),
    });
  }

  public childrenOf(parentSessionId: string): readonly string[] {
    return this.links.filter((link) => link.parent === parentSessionId).map((link) => link.child);
  }

  public childOfCall(callId: string): string | undefined {
    return this.links.find((link) => link.callId === callId)?.child;
  }
}

const workspaceOf = async (prefix: string): Promise<string> => mkdtemp(join(tmpdir(), prefix));

/** 初始化一个带首个提交的最小仓库（worktree 需要 HEAD）。 */
const initGitRepo = (root: string): void => {
  const options = { cwd: root, stdio: 'ignore' as const };
  execFileSync('git', ['init'], options);
  execFileSync('git', ['config', 'user.email', 'cov@example.test'], options);
  execFileSync('git', ['config', 'user.name', 'cov'], options);
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], options);
  writeFileSync(join(root, 'base.txt'), 'base', 'utf8');
  execFileSync('git', ['add', '-A'], options);
  execFileSync('git', ['commit', '-m', 'init'], options);
};

describe('SubagentOrchestrator', () => {
  test('深度上限 / 父已取消：不建工作树直接失败', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-sub-depth-');
    try {
      const ports = new PortsFixture(workspace);
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxDepth: 1, maxSteps: 3, maxConcurrency: 2 });
      const tooDeep = await orchestrator.run({ task: 'deep', parentSessionId: 'p', depth: 1 });
      assert.equal(tooDeep.ok, false);
      assert.match(String(tooDeep.error), /深度已达上限/u);
      const controller = new AbortController();
      controller.abort('user');
      const cancelled = await orchestrator.run({
        task: 'cancel',
        parentSessionId: 'p',
        depth: 0,
        signal: controller.signal,
      });
      assert.equal(cancelled.ok, false);
      assert.equal(cancelled.error, CANCELLED_BY_PARENT_MESSAGE);
      assert.equal(orchestrator.maxDepth(), 1);
      assert.equal(orchestrator.maxSteps(), 3);
      assert.equal(orchestrator.maxConcurrency(), 2);
      assert.throws(
        () => new SubagentOrchestrator(ports.build(), { maxConcurrency: 0 }),
        /subagentConcurrency/u,
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('排队期间父取消：拿到槽位后直接失败，不进模型', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-sub-queue-');
    try {
      const ports = new PortsFixture(workspace);
      const blocking = new BlockingModel();
      ports.model = blocking;
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxConcurrency: 1, maxSteps: 2 });
      const first = orchestrator.run({ task: 'blocker', parentSessionId: 'p', depth: 0 });
      await waitFor(() => blocking.entered, '第一个子任务进入模型');
      const controller = new AbortController();
      const second = orchestrator.run({
        task: 'queued',
        parentSessionId: 'p',
        depth: 0,
        signal: controller.signal,
      });
      controller.abort('user');
      blocking.gate.resolve();
      const firstResult = await first;
      const secondResult = await second;
      assert.equal(firstResult.ok, true);
      assert.equal(secondResult.ok, false);
      assert.equal(secondResult.error, CANCELLED_BY_PARENT_MESSAGE);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('copy 隔离成功路径：写入被禁止、结果进父子树、轨迹落父存储', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-sub-ok-');
    try {
      const ports = new PortsFixture(workspace);
      ports.model = new AnsweringModel();
      const tree = new TreeFake();
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxSteps: 2 }, tree);
      const result = await orchestrator.run({
        task: '做点事',
        parentSessionId: 'parent-1',
        callId: 'call-9',
        depth: 0,
      });
      assert.equal(result.ok, true, String(result.error));
      assert.equal(result.output, 'done');
      assert.equal(result.writesForbidden, true);
      assert.ok(result.events.length > 0);
      assert.deepEqual(orchestrator.childrenOf('parent-1'), [result.sessionId]);
      assert.deepEqual(tree.links[0], { parent: 'parent-1', child: result.sessionId, callId: 'call-9' });
      assert.ok(ports.storage.saves.some((save) => save.sessionId === result.sessionId));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('轨迹持久化失败只告警；失败子代仍进父子树', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-sub-fail-');
    try {
      const ports = new PortsFixture(workspace);
      ports.model = new FailingModel();
      ports.storage.failSave = true;
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxSteps: 2 });
      const result = await orchestrator.run({ task: '失败', parentSessionId: 'parent-2', depth: 0 });
      assert.equal(result.ok, false);
      assert.match(String(result.error), /上游 500/u);
      assert.ok(orchestrator.childrenOf('parent-2').includes(result.sessionId));
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('runAll：批量执行共享并发闸门并保序返回', async () => {
    const workspace = await workspaceOf('attestkern-cov-g-sub-all-');
    try {
      const ports = new PortsFixture(workspace);
      ports.model = new AnsweringModel();
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxConcurrency: 2, maxSteps: 2 });
      const results = await orchestrator.runAll([
        { task: 'a', parentSessionId: 'p', depth: 0 },
        { task: 'b', parentSessionId: 'p', depth: 0 },
      ]);
      assert.equal(results.length, 2);
      assert.equal(results[0]?.ok, true);
      assert.equal(results[1]?.ok, true);
      assert.notEqual(results[0]?.sessionId, results[1]?.sessionId);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  test('worktree 隔离：改动采集为 patch 并回传文件清单', async () => {
    const repo = await workspaceOf('attestkern-cov-g-sub-worktree-');
    try {
      initGitRepo(repo);
      const ports = new PortsFixture(repo);
      ports.model = new ToolCallingModel();
      const tools = new ProbeTools();
      ports.tools = tools as unknown as ToolPort;
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxSteps: 3 });
      const result = await orchestrator.run({ task: '写探针', parentSessionId: 'p', depth: 0 });
      assert.equal(result.ok, true, String(result.error));
      assert.deepEqual(result.changedFiles, ['probe.txt']);
      assert.equal(typeof result.patchPath, 'string');
      assert.equal(result.writesForbidden, undefined);
      assert.ok(existsSync(join(repo, String(result.patchPath))));
      assert.equal(existsSync(join(repo, 'probe.txt')), false, '主工作区不得被子代直接写入');
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }, 60_000);

  test('worktree 改动采集失败：显式标记 writesUnrecoverable', async () => {
    const repo = await workspaceOf('attestkern-cov-g-sub-writes-');
    try {
      initGitRepo(repo);
      const ports = new PortsFixture(repo);
      ports.model = new ToolCallingModel();
      const tools = new ProbeTools();
      tools.removeGit = true;
      ports.tools = tools as unknown as ToolPort;
      const orchestrator = new SubagentOrchestrator(ports.build(), { maxSteps: 3 });
      const result = await orchestrator.run({ task: '破坏采集', parentSessionId: 'p', depth: 0 });
      assert.equal(result.ok, true, String(result.error));
      assert.equal(result.writesUnrecoverable, true);
      assert.equal(result.changedFiles, undefined);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
});
