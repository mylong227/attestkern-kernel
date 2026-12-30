import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { onTestFinished, test } from 'vitest';
import { IsolationGuard } from '../../src/kernel/security/api/sandbox.ts';
import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { SandboxCommandWrapper } from '../../src/kernel/adapters/sandbox/sandboxCommandWrapper.ts';
import { DelegatedSandbox } from '../../src/kernel/subagent/delegatedSandbox.ts';
import { worktreeOps } from '../../src/kernel/subagent/worktreeOps.ts';
import { SubagentToolScope } from '../../src/kernel/subagent/subagentToolScope.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import { isolationProof, minimumIsolation } from '../fixtures/isolationProof.ts';
import { AttestKernel, JsonlStorage, MemoryStorage, MockModel } from '../../src/index.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';

const repo = async () => {
  const root = await mkdtemp(join(tmpdir(), 'scope-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
};

test('已绑定的复制工作区只限制写入，无法换根还要禁用网络读取', () => {
  const request = { task: 'read', parentSessionId: 'p', depth: 0 };
  const tools = ['read_file', 'web_fetch', 'web_search', 'plan_write', 'plan_present', 'write_file', 'custom'];
  assert.deepEqual(SubagentToolScope.writeForbidden(request, tools, 'copy').tools, tools.slice(0, 3));
  assert.deepEqual(SubagentToolScope.writeForbidden({ ...request, tools }, tools, 'unbound').tools, ['read_file']);
});

test('交接补丁不得经目录联结写到工作区以外', async () => {
  const root = await repo();
  const other = await repo();
  await symlink(other, join(root, '.attestkern'), 'junction');
  await assert.rejects(worktreeOps.persistChanges(root, 'task', { patch: 'candidate', files: ['file'], truncated: false }));
  assert.deepEqual(await readdir(other), []);
});

test.each(['missing', 'absent', 'wrong-root', 'expired', 'unbound', 'valid'] as const)(
  'R40-1/2 父根有效不代表子根有效，命令包装器与门禁使用同一后端 %s', async mode => {
    const root = await repo();
    const child = join(root, 'child');
    await mkdir(child);
    let dispatches = 0;
    let now = 1;
    let scopes = 0;
    const backend = (workspaceRoot: string): SandboxPort => ({
      name: 'controlled', check: async () => ({ allowed: true }),
      wrapCommand: command => { dispatches++; return command; },
      isolationEvidence: () => {
        if (workspaceRoot === root) return { ...isolationProof, workspaceRoot };
        if (mode === 'missing') return undefined;
        return {
          ...isolationProof, workspaceRoot: mode === 'wrong-root' ? root : workspaceRoot, expiresAtMs: 50,
          axes: { ...isolationProof.axes, 'blocked-egress': mode === 'absent' ? 'absent' : 'proven' },
        };
      },
      ...(mode !== 'unbound' && { rescope: (path: string) => { scopes++; return backend(path); } }),
    });
    const guard = new IsolationGuard(backend(root), minimumIsolation, { root, now: () => now, platform: process.platform });
    assert.equal(guard.inspect().satisfied, true);
    const scope = new DelegatedSandbox(guard, child);
    const initial = scope.facts('allocated');
    const commands = new SandboxCommandWrapper(guard, root);
    if (mode === 'expired') now = 51;
    assert.equal((await scope.sandbox.check({ kind: 'command', target: 'test' })).allowed, mode === 'valid');
    if (mode !== 'unbound') assert.equal(guard.rescope(child), scope.sandbox);
    if (mode === 'valid') {
      assert.throws(() => guard.openChild(child), { code: 'CONFLICT' });
      assert.throws(() => guard.openChild(root), { code: 'CONFLICT' });
      assert.equal(commands.wrap('test', child), 'test');
      commands.release('test');
    } else assert.throws(() => commands.wrap('test', child), { code: 'PERMISSION_DENIED' });
    assert.equal(dispatches, mode === 'valid' ? 1 : 0);
    assert.equal(scopes, mode === 'unbound' ? 0 : 1);
    const axis = scope.facts('finished').axes.find(entry => entry.axis === 'blocked-egress');
    assert.equal(axis?.state, mode === 'valid' ? 'proven' : mode === 'absent' ? 'absent' : 'unknown');
    if (mode === 'expired') assert.equal(initial.axes.find(item => item.axis === 'blocked-egress')?.state, 'proven');
    scope.release();
    scope.release();
    assert.throws(() => scope.sandbox.assertDispatch?.(child), { code: 'PERMISSION_DENIED' });
  },
);

test.each(['memory', 'jsonl'])('R40-3/4 复制禁写、并发取消和关闭后读取，父文件不变 %s', async kind => {
  const root = await repo();
  const file = join(root, 'before.txt');
  await writeFile(file, 'original');
  const storage = new MemoryStorage();
  const directory = await repo();
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const model = {
    name: 'controlled',
    generate: async (input: Parameters<MockModel['generate']>[0]) => {
      if (input.messages.some(item => item.content === 'wait')) {
        started.resolve();
        return new Promise<never>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(input.signal?.reason), { once: true });
        });
      }
      return { text: 'ok', usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } };
    },
  };
  const create = () => AttestKernel.create({ workspaceRoot: root, model, workbench: false, receipts: false,
    storage: kind === 'jsonl' ? new JsonlStorage(directory) : storage,
    sandbox: { name: 'plain', check: async () => ({ allowed: true }) } });
  const kernel = await create();
  onTestFinished(() => kernel.close());
  const ports = {
    ...kernel.config, ...kernel.runtime, workspaceRoot: root, maxSteps: 3, childRuntime: subagentRuntimeFactory,
  } as SubagentExecutionPorts;
  const runner = new SubagentOrchestrator(ports);
  const request = { depth: 0, parentSessionId: 'parent', tools: ['shell', 'read_file', 'write_file', 'untrusted_extension'] };
  const cancelled = runner.run({ ...request, task: 'wait', signal: controller.signal,
    delegationUsage: { used: 1, maxCalls: 5 } });
  await started.promise;
  const done = await runner.run({ ...request, task: 'read', delegationUsage: { used: 2, maxCalls: 4 } });
  controller.abort();
  const stopped = await cancelled;
  assert.equal(done.ok, true, done.error);
  assert.equal(stopped.handoff?.outcome, 'cancelled');
  assert.equal(done.handoff?.budget.usageTokens, 5);
  assert.equal(stopped.handoff?.budget.remainingCalls, 4);
  assert.equal(done.handoff?.budget.remainingCalls, 2);
  assert.deepEqual(done.handoff?.tools, ['read_file']);
  assert.equal(done.handoff?.workspace.kind, 'copy');
  assert.equal(done.writesForbidden, true);
  assert.equal(await readFile(file, 'utf8'), 'original');
  await kernel.close();
  const reader = await create();
  onTestFinished(() => reader.close());
  for (const result of [stopped, done]) {
    const stored = await reader.verification.handoff('parent', result.sessionId);
    assert.equal(stored?.release, 'released');
    assert.equal(stored?.changes.state, 'none');
    assert.equal(stored?.persisted, true);
    assert.equal(stored?.workspace.id, result.handoff?.workspace.id);
  }
}, 30_000);
