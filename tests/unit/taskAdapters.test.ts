import assert from 'node:assert/strict';
import { link, mkdtemp, readdir, rename, rm, symlink } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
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
