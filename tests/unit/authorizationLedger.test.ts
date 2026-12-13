/**
 * 单次授权台账：issue/consume、复用/过期/摘要/快照不匹配、跨重启持久化与坏行 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AuthorizationLedger,
  AuthorizationLedgerError,
} from '../../src/kernel/receipts/authorizationLedger.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'attestkern-auth-'));

const request = {
  decisionId: 'dec:call-1',
  requestDigest: 'a'.repeat(64),
  policySnapshotHash: 'b'.repeat(64),
};

test('AuthorizationLedger：签发 → 消费 → 复用拒绝；跨重启仍是已用', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-1');
  const clock = (): number => Date.parse('2026-11-09T00:00:30.000Z');
  const ledger = AuthorizationLedger.open(path, clock);
  const token = ledger.issue({ ...request, now: new Date('2026-11-09T00:00:00.000Z') });
  assert.equal(token.authorizationId, 'auth:dec:call-1');
  assert.equal(ledger.token(token.authorizationId)?.usedAt, undefined);

  const ok = ledger.consume(
    token.authorizationId,
    request.requestDigest,
    request.policySnapshotHash,
    new Date('2026-11-09T00:00:30.000Z'),
  );
  assert.equal(ok.ok, true);
  const reused = ledger.consume(
    token.authorizationId,
    request.requestDigest,
    request.policySnapshotHash,
    new Date('2026-11-09T00:00:40.000Z'),
  );
  assert.equal(reused.code, 'REUSED');

  const reloaded = AuthorizationLedger.open(path, clock);
  assert.equal(reloaded.consume(
    token.authorizationId,
    request.requestDigest,
    request.policySnapshotHash,
  ).code, 'REUSED');
});

test('AuthorizationLedger：摘要/快照/过期/未知均拒绝', async () => {
  const root = await workspace();
  const ledger = AuthorizationLedger.open(
    AuthorizationLedger.pathFor(root, 'sess-2'),
    () => Date.parse('2026-11-09T00:00:30.000Z'),
  );
  const token = ledger.issue({ ...request, now: new Date('2026-11-09T00:00:00.000Z') });
  const inside = new Date('2026-11-09T00:00:30.000Z');
  assert.equal(
    ledger.consume(
      token.authorizationId,
      'c'.repeat(64),
      request.policySnapshotHash,
      inside,
    ).code,
    'REQUEST_MISMATCH',
  );
  assert.equal(
    ledger.consume(
      token.authorizationId,
      request.requestDigest,
      'd'.repeat(64),
      inside,
    ).code,
    'SNAPSHOT_MISMATCH',
  );
  assert.equal(
    ledger.consume(
      token.authorizationId,
      request.requestDigest,
      request.policySnapshotHash,
      new Date('2026-11-09T00:02:00.000Z'),
    ).code,
    'EXPIRED',
  );
  assert.equal(
    ledger.consume('auth:missing', request.requestDigest, request.policySnapshotHash).code,
    'UNKNOWN',
  );
});

test('AuthorizationLedger：重复签发与坏行 fail-closed', async () => {
  const root = await workspace();
  const ledger = AuthorizationLedger.open(AuthorizationLedger.pathFor(root, 'sess-3'));
  ledger.issue(request);
  assert.throws(() => ledger.issue(request), AuthorizationLedgerError);

  const broken = join(root, 'broken.jsonl');
  await writeFile(broken, '{oops}\n', 'utf8');
  assert.throws(() => AuthorizationLedger.open(broken), AuthorizationLedgerError);
});

test('授权台账：过期令牌不驻留内存，但文件历史完整保留（2026-11-10 信息保全）', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-4');
  const issuedAt = new Date('2026-11-09T00:00:00.000Z');
  const writer = AuthorizationLedger.open(path, () => issuedAt.getTime());
  writer.issue({
    decisionId: 'dec:short',
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: 'b'.repeat(64),
    ttlSeconds: 60,
    now: issuedAt,
  });
  writer.issue({
    decisionId: 'dec:long',
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: 'b'.repeat(64),
    ttlSeconds: 86_400,
    now: issuedAt,
  });
  // 越过短令牌有效期后重开：short 从内存清除，long 保留（可继续判定）。
  const later = Date.parse('2026-11-09T00:05:00.000Z');
  const reloaded = AuthorizationLedger.open(path, () => later);
  assert.equal(reloaded.token('auth:dec:short'), undefined, '过期令牌不驻留内存');
  assert.ok(reloaded.token('auth:dec:long') !== undefined, '未过期令牌必须保留');
  const text = await readFile(path, 'utf8');
  assert.match(text, /auth:dec:short/u, '过期令牌的签发历史仍完整留在文件里');
  assert.match(text, /auth:dec:long/u);
});

test('AuthorizationLedger：过期/清扫后同一 decisionId 永不重签（2026-11-11 审计 P1）', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-5');
  const issuedAt = new Date('2026-11-09T00:00:00.000Z');
  const writer = AuthorizationLedger.open(path, () => issuedAt.getTime());
  writer.issue({
    decisionId: 'dec:short',
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: 'b'.repeat(64),
    ttlSeconds: 60,
    now: issuedAt,
  });
  // 令牌过期并被清扫（consume 的 EXPIRED 分支 / 摊还清扫都会移出内存）后，
  // 同一 decisionId 重签必须被拒——否则文件出现第二条 issue 行，下次 open() 重放
  // 抛 duplicate，台账永久打不开。
  assert.throws(
    () => writer.issue({ ...request, decisionId: 'dec:short' }),
    AuthorizationLedgerError,
  );
  // 跨重启重放（含过期清扫）后同样拒绝重签，且台账本身可正常打开。
  const later = Date.parse('2026-11-09T00:05:00.000Z');
  const reloaded = AuthorizationLedger.open(path, () => later);
  assert.throws(
    () => reloaded.issue({ ...request, decisionId: 'dec:short' }),
    AuthorizationLedgerError,
  );
  const text = await readFile(path, 'utf8');
  assert.equal(text.match(/"kind":"issue"/gu)?.length, 1, '文件只应有第一条 issue 行');
});

test('AuthorizationLedger：跨进程并发消费同一令牌只有一个赢家（原子认领）', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-race');
  const first = AuthorizationLedger.open(path);
  const token = first.issue(request);

  const a = AuthorizationLedger.open(path);
  const b = AuthorizationLedger.open(path);
  assert.equal(
    a.consume(token.authorizationId, request.requestDigest, request.policySnapshotHash).ok,
    true,
  );
  const loser = b.consume(token.authorizationId, request.requestDigest, request.policySnapshotHash);
  assert.equal(loser.ok, false, '令牌只能被一个进程消费');
  assert.equal(loser.code, 'REUSED');
});

test('AuthorizationLedger：跨进程并发签发同一 ID 只有一个赢家（锁内重放）', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-issue-race');
  const first = AuthorizationLedger.open(path);
  const second = AuthorizationLedger.open(path);
  const token = first.issue(request);
  assert.throws(
    () => second.issue(request),
    AuthorizationLedgerError,
    '第二个进程必须在锁内重放后看到已签发的 ID',
  );
  assert.equal(first.token(token.authorizationId)?.authorizationId, token.authorizationId);
});

test('AuthorizationLedger：台账锁被占用时 issue fail-closed（不静默跳过）', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-busy');
  const ledger = AuthorizationLedger.open(path);
  const holder = new FileLock(path, { waitMs: 0, sliceMs: 1 });
  holder.withLock(() => {
    assert.throws(() => ledger.issue(request), /busy|另一个进程/u);
  });
});
