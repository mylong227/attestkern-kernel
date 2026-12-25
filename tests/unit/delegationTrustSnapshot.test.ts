/**
 * 委托信任快照的加载契约（2026-12-12 CR P1-2）。
 *
 * 旧实现对 `revoked` / `issuers` 里的非法条目逐条过滤：漂移快照会被读成「没有任何吊销」，
 * 已吊销令牌重新可用且调用方拿不到错误。本判据钉住 fail-closed：存在但形状不符即整份拒绝。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DelegationTrustRegistry } from '../../src/kernel/security/delegationTrustRegistry.ts';

const withSnapshot = (content: unknown, run: (path: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-trust-snapshot-'));
  try {
    const path = join(dir, 'trust.json');
    writeFileSync(path, JSON.stringify(content), 'utf8');
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('快照缺失 ⇒ 空注册表（不是错误）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-trust-missing-'));
  try {
    const registry = new DelegationTrustRegistry().load(join(dir, 'absent.json'));
    assert.deepEqual(registry.issuers(), []);
    assert.deepEqual(registry.revokedTokens(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('吊销表原样恢复', () => {
  withSnapshot({ issuers: [], revoked: ['del:one', 'del:two'] }, (path) => {
    const registry = new DelegationTrustRegistry().load(path);
    assert.equal(registry.isRevoked('del:one'), true);
    assert.equal(registry.isRevoked('del:two'), true);
    assert.equal(registry.isRevoked('del:other'), false);
  });
});

test('字段整体缺失按空表兼容', () => {
  withSnapshot({}, (path) => {
    const registry = new DelegationTrustRegistry().load(path);
    assert.deepEqual(registry.revokedTokens(), []);
    assert.deepEqual(registry.issuers(), []);
  });
});

test('revoked 含非字符串条目 ⇒ 整份拒绝（不得静默清空吊销表）', () => {
  withSnapshot({ issuers: [], revoked: [{ tokenId: 'del:one' }] }, (path) => {
    assert.throws(
      () => new DelegationTrustRegistry().load(path),
      (error: unknown) =>
        (error as { code?: string }).code === 'INVALID_ARGUMENT' &&
        /DELEGATION_TRUST_SNAPSHOT_INVALID/u.test((error as Error).message),
    );
  });
});

test('issuer 缺 publicKeySsh ⇒ 整份拒绝（不得静默丢弃信任根）', () => {
  withSnapshot({ issuers: [{ kid: 'k1' }], revoked: [] }, (path) => {
    assert.throws(
      () => new DelegationTrustRegistry().load(path),
      (error: unknown) =>
        (error as { code?: string }).code === 'INVALID_ARGUMENT' &&
        /DELEGATION_TRUST_SNAPSHOT_INVALID/u.test((error as Error).message),
    );
  });
});

test('顶层不是对象 ⇒ 拒绝', () => {
  withSnapshot([1, 2, 3], (path) => {
    assert.throws(
      () => new DelegationTrustRegistry().load(path),
      (error: unknown) =>
        (error as { code?: string }).code === 'INVALID_ARGUMENT' &&
        /DELEGATION_TRUST_SNAPSHOT_INVALID/u.test((error as Error).message),
    );
  });
});
