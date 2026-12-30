/**
 * 旧版文件检查点：预览 → 宿主确认 → 迁移 → 重复确认拒绝 → 回滚。
 *
 * 仓库内先 `npm run build`，再 `node examples/host-integration/legacy-checkpoint-migration.mjs`。
 * 需要本机 Git（`GitWorkspaceSnapshot` 只捕获相对 HEAD 的变更）。
 * 脚本只构造示例旧数据；真实迁移必须由宿主独立核对旧检查点的归属与完整性。
 */
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JsonlStorage } from '@attestkern/kernel';
import { CheckpointManager, GitWorkspaceSnapshot } from '@attestkern/kernel/maintenance';

const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-migrate-example-'));
const sessions = join(workspaceRoot, 'sessions');
const legacyDir = join(workspaceRoot, '.attestkern-checkpoints');
const sessionId = 'orders';
const label = 'before-summary';
const storage = new JsonlStorage(sessions);
const snapshotter = new GitWorkspaceSnapshot();
const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
};
try {
  const git = (args) => execFileSync('git', ['-c', 'user.email=example@attestkern.invalid',
    '-c', 'user.name=Host Example', '-c', 'commit.gpgsign=false', ...args], {
    cwd: workspaceRoot, env: gitEnv, stdio: 'pipe', encoding: 'utf8',
  });
  git(['init', '--quiet']);
  // 示例把宿主存储放在临时工程下，恢复范围只应包含示例源码。
  await writeFile(join(workspaceRoot, '.git', 'info', 'exclude'), '/sessions/\n/.attestkern-checkpoints/\n');
  await writeFile(join(workspaceRoot, 'summary.txt'), 'published\n', 'utf8');
  git(['add', 'summary.txt']);
  git(['commit', '--quiet', '-m', 'baseline']);
  await writeFile(join(workspaceRoot, 'summary.txt'), 'checkpoint draft\n', 'utf8');

  // 固定两条旧版会话记录，演示迁移时不依赖当前运行时如何创建新事件。
  const original = {
    id: 'legacy-user', type: 'user', sessionId, timestamp: '2026-01-01T00:00:00.000Z',
    payload: { content: 'draft the summary' },
  };
  const answer = {
    id: 'legacy-assistant', type: 'assistant', sessionId, timestamp: '2026-01-01T00:00:01.000Z',
    payload: { content: 'newer answer' },
  };
  await storage.save(sessionId, [original]);
  // 旧布局把文件快照直接放在 <workspace>/.attestkern-checkpoints 下。
  const legacy = new CheckpointManager(storage, { workspaceRoot, snapshotter, stateDir: legacyDir });
  await legacy.snapshot(sessionId, label);
  // 旧索引没有 v1 摘要。这里只改写测试夹具；真实升级无需也不应重写旧索引。
  const index = await storage.load(`checkpoint_index:${sessionId}`);
  const { eventDigest: _eventDigest, fileDigest: _fileDigest, ...oldMeta } = index[0].payload;
  await storage.save(`checkpoint_index:${sessionId}`, index.map((event) => ({
    ...event, payload: oldMeta,
  })));
  // 示例宿主在受控写入时记录前后摘要。迁移不能替旧写入补造归属。
  const file = join(workspaceRoot, 'summary.txt');
  const digest = async () => createHash('sha256').update(await readFile(file)).digest('hex');
  const before = await digest();
  await writeFile(file, 'newer work\n', 'utf8');
  const change = { id: 'write', type: 'turn_verification', sessionId, timestamp: '2026-01-01T00:00:02.000Z',
    payload: { schemaVersion: 1, changes: [{ path: 'summary.txt', before, after: await digest() }] } };
  await storage.save(sessionId, [original, answer, change]);

  const manager = new CheckpointManager(storage, { workspaceRoot, snapshotter });
  const legacySnapshot = join(legacyDir, sessionId, `${label}.files.json`);
  const legacyBytes = await readFile(legacySnapshot);
  const historyBefore = await storage.load(sessionId);
  const preview = await manager.migrateLegacy(sessionId, label);
  assert.match(preview.eventDigest, /^v1:[a-f0-9]{64}$/u);
  assert.match(preview.fileDigest, /^v1:[a-f0-9]{64}$/u);
  assert.deepEqual(await storage.load(sessionId), historyBefore, '预览不得修改主会话');
  assert.deepEqual(await readFile(legacySnapshot), legacyBytes, '预览不得修改旧快照');
  console.log(`[migrate] preview ${preview.label} event=${preview.eventDigest.slice(0, 15)}…`);

  // 真实宿主在这里独立核对旧索引、快照归属和业务确认；本脚本只演示原样回传预览。
  await assert.rejects(
    manager.migrateLegacy(sessionId, label, { ...preview, eventDigest: `v1:${'0'.repeat(64)}` }),
    (error) => error.code === 'CONFLICT',
  );
  assert.deepEqual(await storage.load(sessionId), historyBefore, '错误确认不得修改会话');
  const migrated = await manager.migrateLegacy(sessionId, label, preview);
  assert.deepEqual(migrated, preview);
  assert.deepEqual(await storage.load(sessionId), historyBefore, '迁移不得改写主会话历史');
  assert.deepEqual(await readFile(legacySnapshot), legacyBytes, '迁移保留旧快照，不代宿主清理');
  const [scope] = (await readdir(legacyDir)).filter((name) => name !== sessionId);
  const target = join(legacyDir, scope, sessionId, `${label}.files.json`);
  assert.ok((await stat(target)).size > 0, '新作用域中应存在迁移后的快照副本');
  console.log('[migrate] confirmed; main history unchanged; scoped copy created');

  // 索引已有摘要后再次确认是冲突，不是静默成功；宿主应记录首次成功结果并对账。
  await assert.rejects(manager.migrateLegacy(sessionId, label, preview),
    (error) => error.code === 'CONFLICT');
  console.log('[migrate] repeated confirm -> CONFLICT (already migrated)');

  const actions = await manager.preview(sessionId, label);
  assert.equal(actions.history, 'prefix');
  assert.equal(actions.pendingRecovery, false);
  assert.deepEqual(actions.entries, [{ path: 'summary.txt', action: 'would-write' }]);
  await manager.rollback(sessionId, label, actions.previewId);
  assert.deepEqual(await storage.load(sessionId), [original]);
  assert.equal(await readFile(join(workspaceRoot, 'summary.txt'), 'utf8'), 'checkpoint draft\n');
  console.log('[rollback] restored checkpoint events and Git-tracked file');
} finally {
  await rm(workspaceRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
