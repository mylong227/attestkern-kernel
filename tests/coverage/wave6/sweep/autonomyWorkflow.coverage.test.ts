/**
 * wave6 清扫 · 自治域（工作流层并发策略 / 声明写集快照 / 运行锁 / 隔离开壳）。
 *
 * - `WorkflowLayerPolicy`：mayWrite 与 shouldSerialize 的全部判据（未知写集 ⇒ 串行、
 *   全写者知情声明且两两不相交才并发）、路径归一化与目录前缀冲突；
 * - `WorkflowWriteSnapshot`：不存在/目录/越界路径的捕获口径、恢复与删除、二进制内容；
 * - `WorkflowRunLock`：非法 runId、抢占/释放/存活探测、半截锁 5s 宽限、同主机死 PID 接管、
 *   跨主机只能靠年龄；
 * - `WorkflowIsolatedRun`：persist 显式拒绝；非隔离路径原样透传工作区根。
 *
 * 不起 git / 子进程：`isolate:true` 会创建真实 worktree，按约束不测（见报告「不可达」）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, test } from 'vitest';

import { WorkflowLayerPolicy } from '../../../../src/kernel/autonomy/workflowLayerPolicy.ts';
import { WorkflowWriteSnapshotCapturer } from '../../../../src/kernel/autonomy/workflowWriteSnapshot/workflowWriteSnapshotCapturer.ts';
import { conditionalFileSet, BoundedFileObserver } from '../../../../src/kernel/util/api/fileAccess.ts';
import { WorkflowWrites } from '../../../fixtures/workflowWrites.ts';
import { WorkflowRunLock } from '../../../../src/kernel/autonomy/workflowRunLock.ts';
import { WorkflowIsolatedRun } from '../../../../src/kernel/autonomy/workflowIsolatedRun.ts';
import { MUTATING_TOOLS } from '../../../../src/kernel/composition/toolGate.ts';
import type { WorkflowStep } from '../../../../src/contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowRunnerOptions } from '../../../../src/kernel/autonomy/workflowRunner.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { WorkflowResult } from '../../../../src/kernel/autonomy/workflowTypes/workflowResult.ts';

const roots: string[] = [];
const snapshots = new WorkflowWriteSnapshotCapturer(conditionalFileSet, new BoundedFileObserver());

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 步骤。 */
const stepOf = (extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id: 's1',
  prompt: 'p',
  ...extra,
});

/** 取一个写类工具名（真实集合，不硬编码字符串）。 */
const mutatingName = [...MUTATING_TOOLS][0] ?? 'write_file';

test('WorkflowLayerPolicy.mayWrite：未声明工具即视为可能写；显式只读集合为否', () => {
  assert.equal(WorkflowLayerPolicy.mayWrite(stepOf()), true);
  assert.equal(WorkflowLayerPolicy.mayWrite(stepOf({ tools: [] })), false);
  assert.equal(WorkflowLayerPolicy.mayWrite(stepOf({ tools: ['read_file', 'grep'] })), false);
  assert.equal(WorkflowLayerPolicy.mayWrite(stepOf({ tools: [mutatingName] })), true);
});

test('WorkflowLayerPolicy.shouldSerialize：单步/纯只读并发，混入写者即串行', () => {
  assert.equal(WorkflowLayerPolicy.shouldSerialize([]), false);
  assert.equal(WorkflowLayerPolicy.shouldSerialize([stepOf()]), false);
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: ['read_file'] }),
      stepOf({ id: 'b', tools: ['grep'] }),
    ]),
    false,
  );
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: ['read_file'] }),
      stepOf({ id: 'b', tools: [mutatingName], writes: ['x.ts'] }),
    ]),
    true,
    '读者在场时写集声明排除不了读-写竞争',
  );
});

test('WorkflowLayerPolicy.shouldSerialize：全写者但缺 tools/writes 声明 ⇒ 串行', () => {
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([stepOf({ id: 'a' }), stepOf({ id: 'b' })]),
    true,
    '未声明 tools ⇒ 写集不可预测',
  );
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: [mutatingName], writes: ['a.ts'] }),
      stepOf({ id: 'b', tools: [mutatingName] }),
    ]),
    true,
    '缺 writes 声明',
  );
});

test('WorkflowLayerPolicy.shouldSerialize：知情声明且写集两两不相交 ⇒ 并发', () => {
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: [mutatingName], writes: ['a.ts'] }),
      stepOf({ id: 'b', tools: [mutatingName], writes: ['b.ts'] }),
    ]),
    false,
  );
  assert.equal(
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: [mutatingName], writes: ['dir/a.ts'] }),
      stepOf({ id: 'b', tools: [mutatingName], writes: ['dir/b.ts'] }),
    ]),
    false,
    '同目录不同文件不冲突',
  );
});

test('WorkflowLayerPolicy.shouldSerialize：相等/目录前缀/反斜杠/空路径都算冲突', () => {
  const serialize = (left: readonly string[], right: readonly string[]): boolean =>
    WorkflowLayerPolicy.shouldSerialize([
      stepOf({ id: 'a', tools: [mutatingName], writes: left }),
      stepOf({ id: 'b', tools: [mutatingName], writes: right }),
    ]);

  assert.equal(serialize(['a.ts'], ['a.ts']), true);
  assert.equal(serialize(['dir'], ['dir/a.ts']), true, '目录写法覆盖其下文件');
  assert.equal(serialize(['dir/a.ts'], ['dir']), true);
  assert.equal(serialize(['dir\\a.ts'], ['dir/a.ts']), true, '反斜杠归一后相等');
  assert.equal(serialize(['dir/'], ['dir/a.ts']), true, '去尾斜杠后是目录前缀');
  assert.equal(serialize(['  a.ts  '], ['a.ts']), true, '去首尾空白');
  assert.equal(serialize([''], ['a.ts']), true, '空路径无法判别 ⇒ 保守冲突');
  assert.equal(serialize(['a.ts'], ['  ']), true);
});

test('WorkflowWriteSnapshot：捕获不存在/已存在/目录/越界路径，恢复时删除已确认的新建、还原旧文件', async () => {
  const root = rootOf();
  mkdirSync(join(root, 'dir'), { recursive: true });
  writeFileSync(join(root, 'keep.txt'), '原始');
  writeFileSync(join(root, 'binary.bin'), Buffer.from([0, 255, 1]));

  const snapshot = await snapshots.capture(root, [
    'keep.txt',
    'new.txt',
    'binary.bin',
    'dir',
    '../outside.txt',
    resolve(root, 'keep.txt'),
  ]);
  assert.equal(snapshot.size, 3, '目录与越界路径不纳入；同一路径的相对/绝对写法归一后去重');
  const complete = await snapshots.capture(root, ['keep.txt', 'new.txt', 'binary.bin']);

  writeFileSync(join(root, 'keep.txt'), '被步骤改掉');
  writeFileSync(join(root, 'new.txt'), '新建');
  writeFileSync(join(root, 'binary.bin'), '文本');
  const blocked = await snapshot.restore();
  assert.equal(blocked.restored, 0);
  assert.equal(blocked.skipped.length, 5);
  complete.recordWrite(WorkflowWrites.effect('keep.txt', '原始', '被步骤改掉'));
  complete.recordWrite(WorkflowWrites.effect('new.txt', null, '新建'));
  complete.recordWrite(WorkflowWrites.effect('binary.bin', Buffer.from([0, 255, 1]), '文本'));
  const report = await complete.restore();
  assert.equal(report.restored, 3, 'restored 只计真正写回/删除的文件');
  assert.deepEqual(
    snapshot.skipped.map((item) => item.reason),
    ['directory', 'outside-workspace'],
    '目录与越界写集如实入 skipped（R4/p09-4），不静默跳过',
  );
  assert.equal(readFileSync(join(root, 'keep.txt'), 'utf8'), '原始');
  assert.deepEqual(readFileSync(join(root, 'binary.bin')), Buffer.from([0, 255, 1]), '二进制按字节还原');
  assert.equal(existsSync(join(root, 'new.txt')), false, '原本不存在的文件回滚时删除');
});

test('WorkflowWriteSnapshot：空写集快照 restore 为 0；读取失败路径不制造假快照', async () => {
  const root = rootOf();
  const empty = await snapshots.capture(root, []);
  assert.equal(empty.size, 0);
  assert.equal((await empty.restore()).restored, 0);

  const withMissing = await snapshots.capture(root, ['not-there.txt']);
  assert.equal(withMissing.size, 1);
  // 原本不存在且步骤也没创建 ⇒ 什么都没做：不计 restored（旧实现虚高 +1）。
  assert.equal((await withMissing.restore()).restored, 0);
  writeFileSync(join(root, 'not-there.txt'), 'x');
  assert.equal((await withMissing.restore()).restored, 0);
  withMissing.recordWrite(WorkflowWrites.effect('not-there.txt', null, 'x'));
  assert.equal((await withMissing.restore()).restored, 1);
  assert.equal(existsSync(join(root, 'not-there.txt')), false);
});

test('WorkflowRunLock：非法 runId 拒绝；路径在 .attestkern/graph-runs 下', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  assert.throws(() => lock.pathOf('a/b'), /runId 非法/u);
  assert.throws(() => lock.pathOf('a'.repeat(81)), /runId 非法/u);
  assert.match(lock.pathOf('run-1'), /\.attestkern[/\\]graph-runs[/\\]run-1\.lock$/u);
});

test('WorkflowRunLock：acquire / isHeld / release 完整生命周期，二次获取被拒', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const info = lock.acquire('run-1');
  assert.equal(info.pid, process.pid);
  assert.equal(info.runId, 'run-1');
  assert.equal(lock.isHeld('run-1'), true);
  assert.throws(() => lock.acquire('run-1'), /正被另一进程续跑/u);

  lock.release('run-1');
  assert.equal(lock.isHeld('run-1'), false);
  assert.equal(existsSync(lock.pathOf('run-1')), false);
  lock.release('run-1');
});

test('WorkflowRunLock：同主机死 PID 的锁可被接管；非本人锁 release 不越权删除', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const path = lock.pathOf('dead-run');
  mkdirSync(join(root, '.attestkern', 'graph-runs'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ pid: 999_999, host: hostname(), at: new Date().toISOString(), runId: 'dead-run' }),
  );
  const taken = lock.acquire('dead-run');
  assert.equal(taken.pid, process.pid);
  assert.equal(lock.isHeld('dead-run'), true);

  writeFileSync(
    path,
    JSON.stringify({ pid: 888_888, host: hostname(), at: new Date().toISOString(), runId: 'dead-run' }),
  );
  lock.release('dead-run');
  assert.equal(existsSync(path), true, '已被他人接管：release 不得删除别人的锁');
});

test('WorkflowRunLock：半截锁在 5s 宽限内拒绝、超过宽限可接管', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const path = lock.pathOf('half');
  mkdirSync(join(root, '.attestkern', 'graph-runs'), { recursive: true });
  writeFileSync(path, '{半截');
  assert.equal(lock.isHeld('half'), true, '宽限内按「可能仍被占用」处理');
  assert.throws(() => lock.acquire('half'), /正被另一进程续跑/u, '宽限内不可接管');

  lock.release('half');
  writeFileSync(path, '{半截');
  const old = (Date.now() - WorkflowRunLock.HALF_WRITTEN_GRACE_MS - 1_000) / 1000;
  utimesSync(path, old, old);
  const retaken = lock.acquire('half');
  assert.equal(retaken.pid, process.pid);
});

test('WorkflowRunLock：跨主机锁不按 PID 判死（只能用 6h 年龄上限）', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const path = lock.pathOf('remote');
  mkdirSync(join(root, '.attestkern', 'graph-runs'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ pid: 1, host: 'some-other-host', at: new Date().toISOString(), runId: 'remote' }),
  );
  assert.equal(lock.isHeld('remote'), true);
  assert.throws(() => lock.acquire('remote'), /正被另一进程续跑/u);
});

test('WorkflowRunLock：超过 6 小时的锁按年龄接管（不依赖 PID 探测）', () => {
  const root = rootOf();
  const lock = new WorkflowRunLock(root);
  const path = lock.pathOf('old');
  mkdirSync(join(root, '.attestkern', 'graph-runs'), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ pid: process.pid, host: hostname(), at: new Date(0).toISOString(), runId: 'old' }),
  );
  const old = (Date.now() - 7 * 60 * 60 * 1000) / 1000;
  utimesSync(path, old, old);
  const taken = lock.acquire('old');
  assert.equal(taken.pid, process.pid);
  assert.deepEqual(readdirSync(join(root, '.attestkern', 'graph-runs')), ['old.lock']);
});

test('WorkflowIsolatedRun：persist 显式 fail-closed；非隔离路径把主仓根透传给运行体', async () => {
  const root = rootOf();
  const ports = { workspaceRoot: root } as unknown as SubagentExecutionPorts;
  const def: WorkflowDef = { steps: [stepOf()] };
  await assert.rejects(
    WorkflowIsolatedRun.runWorkflow(ports, { persist: true } as WorkflowRunnerOptions, def),
    /暂不支持 persist/u,
  );

  const seen: string[] = [];
  const result = await WorkflowIsolatedRun.run(
    { isolate: false, repoRoot: root },
    async (workspace) => {
      seen.push(workspace);
      return { ok: true } as unknown as WorkflowResult;
    },
  );
  assert.deepEqual(seen, [root]);
  assert.equal(result.ok, true);
});

test('WorkflowIsolatedRun：guard 只在隔离成功分支调用（非隔离时不触发）', async () => {
  const root = rootOf();
  let guarded = 0;
  const result = await WorkflowIsolatedRun.run(
    { isolate: false, repoRoot: root, guard: async () => { guarded += 1; } },
    async () => ({ ok: false }) as unknown as WorkflowResult,
  );
  assert.equal(result.ok, false);
  assert.equal(guarded, 0);
});
