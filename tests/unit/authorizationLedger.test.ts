/**
 * 单次授权台账：issue/consume、复用/过期/摘要/快照不匹配、跨重启持久化与坏行 fail-closed。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AuthorizationLedger,
  AuthorizationLedgerError,
} from '../../src/kernel/receipts/authorizationLedger.ts';

const workspace = async (): Promise<string> => mkdtemp(join(tmpdir(), 'omni-auth-'));

const request = {
  decisionId: 'dec:call-1',
  requestDigest: 'a'.repeat(64),
  policySnapshotHash: 'b'.repeat(64),
};

test('AuthorizationLedger：签发 → 消费 → 复用拒绝；跨重启仍是已用', async () => {
  const root = await workspace();
  const path = AuthorizationLedger.pathFor(root, 'sess-1');
  const ledger = AuthorizationLedger.open(path);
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

  const reloaded = AuthorizationLedger.open(path);
  assert.equal(reloaded.consume(
    token.authorizationId,
    request.requestDigest,
    request.policySnapshotHash,
  ).code, 'REUSED');
});

test('AuthorizationLedger：摘要/快照/过期/未知均拒绝', async () => {
  const root = await workspace();
  const ledger = AuthorizationLedger.open(AuthorizationLedger.pathFor(root, 'sess-2'));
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
