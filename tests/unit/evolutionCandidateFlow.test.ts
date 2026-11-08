/**
 * 候选流判据（`BucketedCandidateArchive` + `EliteReentryDiscovery`，L0 → L1，2026-11-08）。
 *
 * ② expand 环的两块：MAP-Elites 式分桶档案（精英保留 + 冻结不删除 + 同工况复活）与
 * 重入发现引擎（复活者优先进入候选流）。本套用例钉住：
 *  1. 桶内按得分降序、同分按入档序；超容量淘汰低分者且冻结寻址同步摘除；
 *  2. `promoted` 永久退役不复活；其它 reason 可 `reviveFor` 复活并回到精英表；
 *  3. 同键重入档 = 全新条目（清冻结状态）；
 *  4. 重入队列 FIFO、每轮上限、**超限丢最新（旧复核优先）**、内层预算透传。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BucketedCandidateArchive } from '../../src/kernel/evolution/bucketedCandidateArchive.ts';
import { EliteReentryDiscovery } from '../../src/kernel/evolution/eliteReentryDiscovery.ts';
import type { Candidate, DiscoveryEngine } from '../../src/contracts/ports/runtime/evolution.ts';

/** 造候选。 */
const candidate = (name: string): Candidate => ({
  skill: { name, description: name, instructions: name },
  source: 'test',
});

/** 假内层发现引擎。 */
class FakeInner implements DiscoveryEngine {
  public calls = 0;
  public readonly delivered: Candidate[] = [];

  public nextCandidates(): Candidate[] {
    this.calls += 1;
    return this.delivered;
  }

  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return { generated: this.calls, maxCandidates: 10 };
  }
}

test('档案：按得分降序、同分按入档序；超容量淘汰低分者', () => {
  const archive = new BucketedCandidateArchive({ maxPerBucket: 2 });
  archive.put(candidate('low'), 'bucket', 1);
  archive.put(candidate('high'), 'bucket', 3);
  archive.put(candidate('mid-a'), 'bucket', 2);
  archive.put(candidate('mid-b'), 'bucket', 2);
  const elites = archive.elites('bucket');
  assert.deepEqual(
    elites.map((entry) => entry.candidate.skill.name),
    ['high', 'mid-a'],
    '容量 2：最高分 + 同分先入者',
  );
  assert.equal(archive.freeze('low', 'rejected:x'), false, '被淘汰条目不可再冻结');
});

test('冻结与复活：promoted 永久退役，其它 reason 可复活并回到精英表', () => {
  const archive = new BucketedCandidateArchive({ maxPerBucket: 4 });
  archive.put(candidate('promoted'), 'bucket', 9);
  archive.put(candidate('rejected'), 'bucket', 5);
  archive.put(candidate('kept'), 'bucket', 1);

  assert.equal(archive.freeze('promoted', 'promoted'), true);
  assert.equal(archive.freeze('rejected', 'rejected:noise'), true);
  assert.deepEqual(
    archive.elites('bucket').map((entry) => entry.candidate.skill.name),
    ['kept'],
    '冻结者不再出现在精英表',
  );

  const revived = archive.reviveFor('bucket');
  assert.deepEqual(revived.map((entry) => entry.candidate.skill.name), ['rejected']);
  assert.deepEqual(
    archive.elites('bucket').map((entry) => entry.candidate.skill.name),
    ['rejected', 'kept'],
    '复活者重新进入精英表（按得分）',
  );
  assert.deepEqual(archive.reviveFor('bucket'), [], '已复活/已退役不再返回');
});

test('promoted 不可降级：先退役后改 reason 仍不复活', () => {
  const archive = new BucketedCandidateArchive();
  archive.put(candidate('x'), 'bucket', 1);
  archive.freeze('x', 'promoted');
  archive.freeze('x', 'rejected:later');
  assert.deepEqual(archive.reviveFor('bucket'), []);
});

test('同键重入档 = 全新条目（清冻结状态、换桶后旧桶不残留）', () => {
  const archive = new BucketedCandidateArchive();
  archive.put(candidate('x'), 'bucket-a', 1);
  archive.freeze('x', 'rejected:noise');
  archive.put(candidate('x'), 'bucket-b', 2);
  assert.deepEqual(archive.elites('bucket-a'), []);
  const revived = archive.reviveFor('bucket-a');
  assert.deepEqual(revived, []);
  assert.deepEqual(
    archive.elites('bucket-b').map((entry) => entry.candidate.skill.name),
    ['x'],
  );
});

test('重入发现：复活者 FIFO 优先、每轮上限、随后让位内层', () => {
  const inner = new FakeInner();
  inner.delivered.push(candidate('twist'));
  const discovery = new EliteReentryDiscovery({ inner, maxReentryPerCycle: 2 });
  discovery.enqueue([candidate('r1'), candidate('r2'), candidate('r3')]);
  assert.equal(discovery.pending(), 3);

  const first = discovery.nextCandidates();
  assert.deepEqual(
    first.map((entry) => entry.skill.name),
    ['r1', 'r2', 'twist'],
    '重入者在前（≤2），内层补足',
  );
  const second = discovery.nextCandidates();
  assert.deepEqual(
    second.map((entry) => entry.skill.name),
    ['r3', 'twist'],
  );
  assert.equal(discovery.pending(), 0);
});

test('重入队列超限丢最新（旧复核优先）', () => {
  const discovery = new EliteReentryDiscovery({
    inner: new FakeInner(),
    maxReentryPerCycle: 1,
    maxQueue: 2,
  });
  discovery.enqueue([candidate('old-1'), candidate('old-2'), candidate('newest')]);
  assert.equal(discovery.pending(), 2);
  const out = discovery.nextCandidates();
  assert.deepEqual(out.map((entry) => entry.skill.name), ['old-1']);
  assert.deepEqual(
    discovery.nextCandidates().map((entry) => entry.skill.name),
    ['old-2'],
    '队列里留下的是两条旧的（最新者被丢弃）',
  );
});

test('预算透传：重入消耗不计入发现预算', () => {
  const inner = new FakeInner();
  const discovery = new EliteReentryDiscovery({ inner });
  discovery.enqueue([candidate('r1')]);
  discovery.nextCandidates();
  assert.deepEqual(discovery.budgetUsed(), { generated: 1, maxCandidates: 10 });
});
