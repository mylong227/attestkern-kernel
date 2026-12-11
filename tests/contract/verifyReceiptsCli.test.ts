// 独立复核器 CLI 的可执行性判据（M5 立信交付物 4）。
//
// 2026-11-07 审计 P0：`scripts/verifyReceipts.ts` 定义的是 `const jcs = ser`，却调用
// `Jcs.serialize` ⇒ 任何**非空**审计包都会抛 `Jcs is not defined`。空包侥幸通过，
// 而既有测试只做文本 grep、从不真正执行它，于是门禁全绿。本文件 spawn 真脚本，
// 用最小但**非空**的包证明离线复核链路可跑通。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Jcs, ReceiptChain } from '../../src/receipts.ts';
import { TestX509 } from '../unit/rfc3161CertificateFixture.ts';
import { TstFixture } from '../unit/rfc3161Fixture.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

test('verifyReceipts.ts：--tsa-trust 走真实 CMS 验签 ⇒ anchored:true（不再 ANCHOR_UNVERIFIED）', () => {
  const payload = {
    seq: 1,
    previousReceiptHash: ReceiptChain.GENESIS,
    receiptId: 'receipt-cli-tsa',
  };
  const payloadBytes = Buffer.from(Jcs.serialize(payload), 'utf8');
  const leaf = TestX509.selfSigned({ commonName: 'TSA', serial: 42 });
  const eContent = TstFixture.tstInfo({
    hashedMessage: TstFixture.digest('sha256', payloadBytes),
  });
  const token = TstFixture.token({
    eContent,
    signature: cryptoSign('sha256', eContent, leaf.keys.privateKey),
  }).toString('base64');
  const pack = {
    issuerId: 'test-issuer',
    exportedAt: '2026-11-08T00:00:00.000Z',
    receipts: [
      {
        payload,
        signature: null,
        anchors: [{ kind: 'rfc3161', anchoredAt: '2026-11-08T00:00:00.000Z', token }],
      },
    ],
  };
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-verify-receipts-tsa-'));
  try {
    const packPath = join(dir, 'audit-pack.json');
    const trustPath = join(dir, 'tsa.pem');
    writeFileSync(packPath, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    writeFileSync(trustPath, leaf.pem, 'utf8');
    const stdout = execFileSync(
      process.execPath,
      [join(ROOT, 'scripts/verifyReceipts.ts'), packPath, '--tsa-trust', trustPath],
      { encoding: 'utf8' },
    );
    const result = JSON.parse(stdout) as {
      ok: boolean;
      complaints?: unknown;
      problems: readonly { code: string }[];
      warnings: readonly { code: string }[];
      verdicts: readonly { anchored: boolean; anchorStatus?: string }[];
    };
    assert.equal(result.ok, true, JSON.stringify(result.problems));
    assert.equal(result.verdicts[0]?.anchored, true);
    assert.equal(result.verdicts[0]?.anchorStatus, 'verified');
    assert.ok(!result.warnings.some((warning) => warning.code === 'ANCHOR_UNVERIFIED'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyReceipts.ts：非空审计包离线复核通过（P0 回归：Jcs is not defined）', () => {
  const payload = {
    seq: 1,
    previousReceiptHash: ReceiptChain.GENESIS,
    receiptId: 'receipt-cli-regression',
  };
  const digestHex = createHash('sha256').update(Jcs.serialize(payload), 'utf8').digest('hex');
  const pack = {
    issuerId: 'test-issuer',
    exportedAt: '2026-11-07T00:00:00.000Z',
    receipts: [
      {
        payload,
        signature: null,
        // 离线锚定校验只核「令牌字节内嵌本回执载荷哈希」。
        anchors: [
          {
            kind: 'rfc3161',
            anchoredAt: '2026-11-07T00:00:00.000Z',
            token: Buffer.from(digestHex, 'hex').toString('base64'),
          },
        ],
      },
    ],
  };
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-verify-receipts-'));
  try {
    const packPath = join(dir, 'audit-pack.json');
    writeFileSync(packPath, `${JSON.stringify(pack, null, 2)}\n`, 'utf8');
    const stdout = execFileSync(
      process.execPath,
      [join(ROOT, 'scripts/verifyReceipts.ts'), packPath],
      { encoding: 'utf8' },
    );
    const result = JSON.parse(stdout) as {
      ok: boolean;
      compliant: boolean;
      receiptCount: number;
      problems: readonly { code: string }[];
      warnings: readonly { code: string }[];
      verdicts: readonly {
        anchored: boolean;
        anchorTokenContainsDigest: boolean;
      }[];
    };
    assert.equal(result.ok, true, `复核器报错：${JSON.stringify(result.problems)}`);
    assert.equal(result.receiptCount, 1);
    // 2026-11-08 巡检 §5.3：独立 CLI 没有 CMS/TSA 验签器，**绝不把「令牌含哈希」当「已锚定」。
    assert.equal(result.compliant, false, '无 TSA 验签不得宣称合规');
    assert.equal(result.verdicts[0]?.anchored, false);
    assert.equal(result.verdicts[0]?.anchorTokenContainsDigest, true);
    assert.ok(result.warnings.some((warning) => warning.code === 'ANCHOR_UNVERIFIED'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
