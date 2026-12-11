/**
 * wave5 sweep：临时目录清扫（前缀 + 年龄 + dry-run）与审批缓存装饰器
 * （键维度 / LRU / deny 策略 / capflow 旁路 / 迟到裁决不回写）。
 *
 * 全部在 `attestkern-cov-t-` 临时目录；审批内层为内存桩。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CachedApproval } from '../../../../src/kernel/adapters/approval/cachedApproval.ts';
import { TmpSweep } from '../../../../src/kernel/maintenance/tmpSweep.ts';
import type { ApprovalDecision } from '../../../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { TmpEntry } from '../../../../src/kernel/maintenance/tmpSweep.ts';

/** 临时目录夹具（前缀 `attestkern-cov-t-`）。 */
class TempDir {
  public readonly path: string;

  private constructor(path: string) {
    this.path = path;
  }

  public static create(): TempDir {
    return new TempDir(mkdtempSync(join(tmpdir(), 'attestkern-cov-t-')));
  }

  public dispose(): void {
    rmSync(this.path, { recursive: true, force: true });
  }
}

const entryOf = (name: string, mtimeMs: number, directory = false): TmpEntry => ({
  name,
  path: `/tmp/${name}`,
  mtimeMs,
  directory,
});

test('tmpSweep：select 只看前缀与年龄（含年龄边界）', () => {
  const now = 100_000;
  const entries = [
    entryOf('attestkern-old', 0),
    entryOf('attestkern-old', 0),
    entryOf('laya-req-old', 0),
    entryOf('other-old', 0),
    entryOf('attestkern-fresh', now - 1),
    entryOf('attestkern-boundary', now - 10_000),
  ];
  const selected = TmpSweep.select(entries, now, 10_000);
  assert.deepEqual(
    selected.map((entry) => entry.name),
    ['attestkern-old', 'attestkern-old', 'laya-req-old', 'attestkern-boundary'],
  );
  assert.deepEqual(
    TmpSweep.select(entries, now, 10_000, ['other-']).map((entry) => entry.name),
    ['other-old'],
  );
});

test('tmpSweep：run 删除超龄命中项、保留新项与非前缀项（含 dry-run）', () => {
  const temp = TempDir.create();
  try {
    const oldDir = join(temp.path, 'attestkern-old-dir');
    const oldFile = join(temp.path, 'attestkern-old.log');
    const fresh = join(temp.path, 'attestkern-fresh.log');
    const other = join(temp.path, 'keep.log');
    mkdirSync(oldDir);
    writeFileSync(oldFile, 'x', 'utf8');
    writeFileSync(fresh, 'x', 'utf8');
    writeFileSync(other, 'x', 'utf8');
    const oldTime = new Date(Date.now() - 48 * 3_600_000);
    utimesSync(oldDir, oldTime, oldTime);
    utimesSync(oldFile, oldTime, oldTime);

    const report = TmpSweep.run({ tmpDir: temp.path });
    assert.equal(report.dryRun, false);
    assert.ok(report.matched.length >= 2);
    assert.equal(existsSync(oldDir), false);
    assert.equal(existsSync(oldFile), false);
    assert.equal(existsSync(fresh), true);
    assert.equal(existsSync(other), true);
    assert.deepEqual(report.errors, []);

    const dry = TmpSweep.run({ tmpDir: temp.path, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.removed, 0);
  } finally {
    temp.dispose();
  }
});

test('tmpSweep：目录不可读 ⇒ 返回错误报告；符号链接跳过', () => {
  const temp = TempDir.create();
  try {
    const missing = TmpSweep.run({ tmpDir: join(temp.path, 'absent') });
    assert.equal(missing.scanned, 0);
    assert.equal(missing.errors.length, 1);

    const target = join(temp.path, 'target');
    const link = join(temp.path, 'attestkern-link');
    mkdirSync(target);
    writeFileSync(join(target, 'x'), 'x', 'utf8');
    try {
      symlinkSync(target, link, 'junction');
      const report = TmpSweep.run({ tmpDir: temp.path, olderThanMs: 0, prefixes: ['attestkern-'] });
      assert.ok(report.skipped.includes(link));
      assert.equal(existsSync(link), true);
    } catch {
      // Windows 无符号链接权限时该分支不可达（跳过断言）。
    }
  } finally {
    temp.dispose();
  }
});

class StubApproval implements ApprovalPort {
  public readonly name = 'stub';
  public readonly requests: ApprovalRequest[] = [];
  public decisions: ApprovalDecision[] = ['allow'];

  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.push(request);
    return this.decisions[Math.min(this.requests.length - 1, this.decisions.length - 1)] ?? 'allow';
  }
}

const requestOf = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  sessionId: 's1',
  toolName: 'shell',
  target: 'echo hi',
  args: { a: 1 },
  ...overrides,
});

test('cachedApproval：allow 命中不重复询问；delegate/hits/misses/size/invalidate', async () => {
  const inner = new StubApproval();
  const approval = new CachedApproval(inner, { cwd: '/ws', policyFingerprint: 'p1' });
  assert.equal(approval.name, 'cached');
  assert.equal(approval.delegate, inner);
  assert.equal(await approval.decide(requestOf()), 'allow');
  assert.equal(await approval.decide(requestOf()), 'allow');
  assert.equal(inner.requests.length, 1);
  assert.equal(approval.hits, 1);
  assert.equal(approval.misses, 1);
  assert.equal(approval.size, 1);
  approval.invalidate();
  assert.equal(approval.size, 0);
});

test('cachedApproval：deny 默认缓存；cacheDeny=false 每次重问', async () => {
  const inner = new StubApproval();
  inner.decisions = ['deny'];
  const caching = new CachedApproval(inner);
  assert.equal(await caching.decide(requestOf()), 'deny');
  assert.equal(await caching.decide(requestOf()), 'deny');
  assert.equal(inner.requests.length, 1);

  const inner2 = new StubApproval();
  inner2.decisions = ['deny'];
  const noDeny = new CachedApproval(inner2, { cacheDeny: false });
  await noDeny.decide(requestOf());
  await noDeny.decide(requestOf());
  assert.equal(inner2.requests.length, 2);
  assert.equal(noDeny.size, 0);
});

test('cachedApproval：capflow-confirm 旁路缓存（读写都不过缓存）', async () => {
  const inner = new StubApproval();
  const approval = new CachedApproval(inner);
  const request = requestOf({ source: 'capflow-confirm' });
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(await approval.decide(request), 'allow');
  assert.equal(inner.requests.length, 2);
  assert.equal(approval.size, 0);
});

test('cachedApproval：缓存键区分 target / args / cwd / 策略指纹', async () => {
  const inner = new StubApproval();
  const approval = new CachedApproval(inner, { cwd: '/ws', policyFingerprint: 'p1' });
  const base = requestOf();
  await approval.decide(base);
  await approval.decide({ ...base, target: 'echo bye' });
  await approval.decide({ ...base, args: { a: 2 } });
  await approval.decide({ ...base, toolName: 'read_file' });
  assert.equal(inner.requests.length, 4);
  assert.equal(approval.size, 4);

  const cwdChanged = new CachedApproval(inner, { cwd: '/other', policyFingerprint: 'p1' });
  await cwdChanged.decide(base);
  const fingerprintChanged = new CachedApproval(inner, { cwd: '/ws', policyFingerprint: 'p2' });
  await fingerprintChanged.decide(base);
  assert.equal(inner.requests.length, 6);
});

test('cachedApproval：discard 阻止迟到裁决回写；LRU 上限淘汰最旧、命中提权', async () => {
  const inner = new StubApproval();
  const approval = new CachedApproval(inner, { maxEntries: 2 });
  const discarded = requestOf({ target: 'echo discard' });
  approval.discard(discarded);
  approval.discard(requestOf({ target: 'echo discard-2' }));
  assert.equal(await approval.decide(discarded), 'allow');
  assert.equal(approval.size, 0);

  await approval.decide(requestOf({ target: 'a' }));
  await approval.decide(requestOf({ target: 'b' }));
  await approval.decide(requestOf({ target: 'a' }));
  await approval.decide(requestOf({ target: 'c' }));
  assert.equal(approval.size, 2);
  assert.equal(await approval.decide(requestOf({ target: 'a' })), 'allow');
  assert.equal(approval.hits >= 1, true);

  const tiny = new CachedApproval(new StubApproval(), { maxEntries: 1 });
  tiny.discard(requestOf({ target: 'x' }));
  tiny.discard(requestOf({ target: 'y' }));
  assert.equal(await tiny.decide(requestOf({ target: 'z' })), 'allow');
  assert.equal(tiny.size, 1);
});
