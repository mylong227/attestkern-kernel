import assert from 'node:assert/strict';
import { link, mkdtemp, readdir, rename, rm, symlink } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { KernelSessionTasks } from '../../src/kernel/bootstrap/kernelSessionTasks.ts';
import { TaskProgress } from '../../src/kernel/bootstrap/attestKernelEventPorts/taskProgress.ts';
import type { AttestTaskSettings } from '../../src/kernel/bootstrap/attestKernelTypes/attestTaskSettings.ts';
import { TaskApproval } from '../../src/kernel/bootstrap/taskApproval.ts';
import { TaskSetup } from '../../src/kernel/bootstrap/taskSetup.ts';
import type { RuntimeTelemetryPort } from '../../src/contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import { sessionStorageInstaller } from '../../src/kernel/adapters/storage/install/session.ts';

test('通知积压与超长文本有界，流重置丢弃未完成的旧文本', async () => {
  const seen: string[] = [];
  const progress = new TaskProgress(event => { seen.push(event.text ?? event.type); });
  progress.onTextDelta('missing session');
  progress.onTextDelta('', 'ignored');
  progress.onTextDelta('before', 'reset');
  progress.onStreamReset('reset');
  progress.onTextDelta('after\n', 'reset');
  progress.onTextDelta('z'.repeat(16_385), 'long');
  progress.onTextDelta('suffix\n', 'long');
  assert.deepEqual(seen.slice(0, 2), ['stream_reset', 'after\n']);
  assert.ok(seen[2] && !seen[2].includes('suffix') && !seen[2].includes('zzz'));
  for (let i = 0; i < 128; i++) progress.onTextDelta('fragment', String(i));
  progress.onTextDelta('overflow\n', 'overflow');
  assert.equal(seen.length, 3);
  const hold = Promise.withResolvers<void>();
  let delivered = 0;
  const busy = new TaskProgress(() => { delivered++; return hold.promise; });
  for (let i = 0; i < 130; i++) busy.onStreamReset('s');
  assert.equal(delivered, 128);
  hold.resolve();
  await hold.promise;
});

test('只有明确同意才会放行，审批拒绝、异常和无编号挂起均拒绝', async () => {
  const request = { sessionId: 's', toolName: 'write', target: 'file' };
  for (const decision of ['allow', 'deny', 'suspend'] as const) {
    assert.equal(await new TaskApproval(() => decision).decide(request), decision === 'allow' ? 'allow' : 'deny');
  }
  const failed = new TaskApproval(async () => Promise.reject(new Error('callback failed')));
  assert.equal(await failed.decide(request), 'deny');
});

test('遥测、沙箱与 MCP 客户端的任务选项映射到原输入，来源冲突或半接线一律拒绝', () => {
  const telemetry = { name: 'host-telemetry', record: () => 1, read: () => [], verify: () => ({}) } as unknown as RuntimeTelemetryPort;
  const sandbox = { name: 'host-sandbox', check: async () => ({ allowed: true }) } as unknown as SandboxPort;
  const servers = [{ name: 'local', url: 'http://127.0.0.1:1/mcp' }];
  const direct = new TaskSetup({
    features: { telemetry: { dir: 'telemetry' }, mcp: { timeoutMs: 5 } }, integrations: { sandbox, mcpServers: servers },
  }).input;
  assert.deepEqual(direct.telemetry, { dir: 'telemetry' });
  assert.equal(direct.sandbox, sandbox);
  assert.deepEqual(direct.mcp, { timeoutMs: 5 });
  const injected = new TaskSetup({ features: { mcp: true }, integrations: { telemetry, mcpServers: servers } }).input;
  assert.equal(injected.telemetry, telemetry);
  assert.deepEqual(injected.mcp, {});
  const off = new TaskSetup({ features: { telemetry: false, mcp: false } }).input;
  assert.equal(off.telemetry, false);
  assert.equal(off.mcp, undefined);
  const invalid = { code: 'CONFIG_ERROR' };
  for (const input of [
    { features: { telemetry: true }, integrations: { telemetry, mcpServers: servers } },
    { integrations: { mcpServers: servers } },
    { features: { mcp: true } },
    { features: { mcp: { timeoutMs: 0 } }, integrations: { mcpServers: servers } },
    { features: { mcp: { allowedServers: [''] } }, integrations: { mcpServers: servers } },
    { features: { telemetry: { dir: ' ' } } },
    { features: { telemetry: 'yes' } },
    { integrations: { sandbox: { name: 'x' } } },
    { integrations: { telemetry: { record() {} } } },
    { riskAcknowledgement: 'unsafe-adapter-combination' },
  ]) assert.throws(() => new TaskSetup(input as unknown as AttestTaskSettings), invalid);
  assert.throws(() => new TaskSetup('mock', { riskAcknowledgement: 'unsafe-adapter-combination' } as never), /受限执行/u);
});

test('会话业务组只传意图：委托、活动回合绑定、参数校验与关停检查', async () => {
  const point = { seq: 3, eventId: 'e3', prefixDigest: 'd' };
  const preview = { sessionId: 's', mode: 'rollback', label: 'cp', targetEventCount: 3, currentEventCount: 3, history: 'prefix' };
  const steered: unknown[] = [];
  const executed: string[] = [];
  let open = true;
  let failing = false;
  const agent = {
    sessionView: async (id: string) => ({ sessionId: id }),
    forkPoints: async () => [point],
    forkAt: async (_id: string, at: unknown) => ({ at }),
    fork: async (id: string, prompt: string) => ({ sessionId: id, finalText: prompt }),
    classifyInterjection: async () => ({ related: true, reason: 'r', score: 1 }),
    steer: async (_id: string, request: unknown) => { steered.push(request); return { status: 'queued', request }; },
    activeTurnId: (id: string) => (id === 'busy' ? 'turn-1' : undefined),
    previewRollback: async () => { if (failing) throw new AttestError(ErrorCode.CONFLICT, '预览已失效'); return preview; },
    previewFiles: async (_id: string, label: string, paths: readonly string[]) => ({ ...preview, mode: 'files', label, paths }),
    restoreFiles: async (_id: string, label: string, confirmation: unknown) => ({ label, confirmation }),
    rollback: async (_id: string, label: string, previewId: string) => ({ label, previewId }),
  };
  const session = new KernelSessionTasks(
    { assertOpen: () => { if (!open) throw new AttestError(ErrorCode.NOT_READY, 'closed'); } },
    agent as unknown as ConstructorParameters<typeof KernelSessionTasks>[1],
    { next: (prefix: string) => `${prefix}-id` },
    { project: async (result: unknown) => ({ status: 'completed', ...(result as object) }) as never },
    async (id, run) => { executed.push(String(id)); return run(); },
  ).bind();
  assert.ok(Object.isFrozen(session));
  assert.deepEqual(await session.view('s'), { sessionId: 's' });
  assert.deepEqual(await session.forkPoints('s'), [point]);
  assert.deepEqual(await session.fork('s', { at: point }), { at: point });
  const branched = await session.fork('s', '继续', { files: undefined });
  assert.equal(branched.status, 'completed');
  assert.equal(branched.sessionId, 's');
  assert.deepEqual(executed, ['s']);
  assert.deepEqual(await session.classify('s', '补充'), { related: true, reason: 'r', score: 1 });
  const receipt = await session.steer('busy', '补充') as unknown as { request: Record<string, unknown> };
  assert.deepEqual(receipt.request, { turnId: 'turn-1', messageId: 'msg-id', text: '补充' });
  await session.steer('busy', '带附件位', { files: undefined });
  assert.equal(steered.length, 2);
  const invalid = { code: 'INVALID_ARGUMENT' };
  for (const call of [
    () => session.view(' '), () => session.fork('s', ''), () => session.fork('s', { at: { eventId: 'e' } } as never),
    () => session.fork('s', null as never), () => session.fork('s', '继续', { extra: 1 } as never),
    () => session.steer('s', ' '), () => session.steer('s', 'x', { extra: 1 } as never), () => session.classify('s', ' '),
    () => session.steer('busy', 'x', { images: 'y' } as never), () => session.fork('s', '继续', { files: 3 } as never),
    () => session.preview('s', { label: ' ' }), () => session.preview('s', { paths: ['a'] }),
    () => session.preview('s', { label: 'cp', paths: [''] }), () => session.preview('s', { label: 'cp', paths: 'a' } as never),
    () => session.preview('s', 'bad' as never), () => session.preview('s', { extra: true } as never),
    () => session.restore('s', { label: 'cp' } as never), () => session.restore('s', { previewId: 'p' } as never),
    () => session.restore('s', { label: 'cp', previewId: 'p', extra: 1 } as never),
  ]) await assert.rejects(call(), invalid);
  await assert.rejects(session.steer('s', '补充'), { code: 'CONFLICT', sessionId: 's' });
  assert.deepEqual(await session.preview('s'), preview);
  assert.deepEqual(await session.preview('s', { label: 'cp', paths: ['a'] }), { ...preview, mode: 'files', label: 'cp', paths: ['a'] });
  assert.deepEqual(await session.restore('s', { label: 'cp', previewId: 'p1' }), { label: 'cp', previewId: 'p1' });
  assert.deepEqual(await session.restore('s', { label: 'cp', previewId: 'p1', paths: ['a'] }), { label: 'cp', confirmation: { paths: ['a'], previewId: 'p1' } });
  failing = true;
  await assert.rejects(session.preview('s'), { code: 'CONFLICT', sessionId: 's', message: '预览已失效' });
  failing = false;
  open = false;
  await assert.rejects(session.view('s'), { code: 'NOT_READY', sessionId: 's' });
});

test('持久会话库拒绝高版本、陌生表、共享文件或目录重定向，不覆盖原库', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-task-storage-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const sessions = join(root, 'sessions');
  const open = () => sessionStorageInstaller.forWorkspace('sqlite', sessions, { workspaceRoot: root, tenantId: undefined });
  const initial = open();
  initial.close?.();
  const [name] = await readdir(sessions);
  const directory = join(sessions, name!);
  const file = join(directory, 'events.db');
  const edit = (sql: string): void => {
    const db = new DatabaseSync(file);
    try { db.exec(sql); } finally { db.close(); }
  };
  edit('PRAGMA user_version = 3');
  assert.throws(open, { code: 'STORAGE_CORRUPT' });
  edit('PRAGMA user_version = 0; DROP TABLE events; CREATE TABLE events (legacy TEXT)');
  assert.throws(open, { code: 'STORAGE_CORRUPT' });
  await link(file, join(root, 'alias.db'));
  assert.throws(open, { code: 'PERMISSION_DENIED' });
  await rm(join(root, 'alias.db'));
  assert.throws(open, { code: 'STORAGE_CORRUPT' });
  const original = join(root, 'original');
  await rename(directory, original);
  await symlink(original, directory, 'junction');
  assert.throws(open, { code: 'PERMISSION_DENIED' });
  assert.throws(() => sessionStorageInstaller.forWorkspace('jsonl', sessions,
    { workspaceRoot: join(original, 'events.db'), tenantId: undefined }), { code: 'INVALID_ARGUMENT' });
});
