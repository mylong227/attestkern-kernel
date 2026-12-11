/**
 * 独立复核器 CLI 与内核的语义对齐判据（2026-12-05 CR P1）。
 *
 * 旧 CLI 缺少内核已有的三道检查：issuer 标签、alg 标签、形状守卫。
 * 同一份交付物在 CLI 判绿、在内核判红（或反之），取证结论无法采信。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { Jcs, ReceiptChain } from '../../src/receipts.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** 跑 CLI，返回退出码与解析后的 JSON 输出。 */
const runCli = (pack: unknown): { code: number; result: { ok: boolean; problems: readonly { code: string }[] } } => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cli-parity-'));
  try {
    const path = join(dir, 'pack.json');
    writeFileSync(path, JSON.stringify(pack, null, 2), 'utf8');
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts/verifyReceipts.ts'), path], {
      encoding: 'utf8',
    });
    return { code: run.status ?? 1, result: JSON.parse(run.stdout) as { ok: boolean; problems: readonly { code: string }[] } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const receiptOf = (issuerId: string, signature: unknown = null): Record<string, unknown> => {
  const payload = {
    receiptId: 'r-1',
    issuerId,
    sessionId: 's',
    seq: 1,
    timestamp: '2026-12-06T00:00:00.000Z',
    previousReceiptHash: ReceiptChain.GENESIS,
    action: { kind: 'tool_call', toolName: 'probe', argsDigest: 'd', ok: true },
  };
  return { payload, signature, anchors: [] };
};

test('CLI：payload.issuerId 与包标签不一致 ⇒ ISSUER_MISMATCH 且退出码 1', () => {
  const outcome = runCli({ issuerId: 'issuer-A', exportedAt: 'x', receipts: [receiptOf('issuer-B')] });
  assert.equal(outcome.code, 1);
  assert.equal(outcome.result.ok, false);
  assert.ok(outcome.result.problems.some((problem) => problem.code === 'ISSUER_MISMATCH'));
});

test('CLI：签名算法标签非 EdDSA ⇒ SIGNATURE_INVALID（不再照 Ed25519 验）', () => {
  const outcome = runCli({
    issuerId: 'issuer-A',
    exportedAt: 'x',
    receipts: [receiptOf('issuer-A', { alg: 'ES256', kid: 'k', value: 'AA' })],
  });
  assert.equal(outcome.code, 1);
  assert.ok(outcome.result.problems.some((problem) => problem.code === 'SIGNATURE_INVALID'));
});

test('CLI：缺 issuerId 的包 ⇒ MALFORMED_PACK（不得靠裸解引用）', () => {
  const outcome = runCli({ exportedAt: 'x', receipts: [receiptOf('issuer-A')] });
  assert.equal(outcome.code, 1);
  assert.ok(outcome.result.problems.some((problem) => problem.code === 'MALFORMED_PACK'));
});

test('CLI：JCS 与签名载荷仍按 payload 计算（正常包保持绿）', () => {
  const receipt = receiptOf('issuer-A');
  const payload = receipt['payload'] as Record<string, unknown>;
  assert.equal(ReceiptChain.hashOf(payload as never).length, 64);
  assert.ok(Jcs.serialize(payload).includes('issuer-A'));
  const outcome = runCli({ issuerId: 'issuer-A', exportedAt: 'x', receipts: [receipt] });
  assert.equal(outcome.code, 0);
  assert.equal(outcome.result.ok, true);
});
