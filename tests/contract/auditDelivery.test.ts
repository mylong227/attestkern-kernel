/**
 * 契约测试：审计交付编码（M20——压缩 / 口令加密 / 分片）。
 *
 * 锁：roundtrip 复核不变式（编码永不改变复核结论与锚定摘要）、传输级篡改检出、
 * 口令错误 fail-closed、压缩真实收益、CLI 零出网复核三种形态。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JoseReceiptSigner, ReceiptChain, type SessionEvent } from '../../src/index.ts';
import { AuditBundles, AuditDeliveries, type SignedAuditBundle } from '../../src/receipts.ts';

const eventOf = (sessionId: string, seq: number, content: string): SessionEvent => ({
  id: `${sessionId}-e${String(seq)}`,
  type: 'system',
  sessionId,
  timestamp: '2026-11-07T00:00:00.000Z',
  seq,
  payload: { content },
});

/** 构造已签名审计包（2 会话 + 全局回执链，与 M16 契约同构）——signer 与签名同源。 */
const buildSigned = async (): Promise<{
  signed: SignedAuditBundle;
  signer: JoseReceiptSigner;
}> => {
  const signer = await JoseReceiptSigner.create({ kid: 'delivery-kid' });
  const chain = new ReceiptChain({ issuerId: 'delivery-issuer', signer });
  for (let index = 0; index < 3; index += 1) {
    await chain.append({
      sessionId: 's1',
      action: { kind: 'checkpoint', label: `cp-${String(index)}`, eventCount: index },
    });
  }
  const receipts = chain.export();
  const events1 = [eventOf('s1', 1, 'a'.repeat(200)), eventOf('s1', 2, 'b'.repeat(200))];
  const events2 = [eventOf('s2', 1, 'c'.repeat(200))];
  const last = receipts.at(-1)!;
  const bundle = AuditBundles.build({
    runs: [
      {
        events: events1,
        certificate: (
          await import('../../src/receipts.ts')
        ).ExecutionCertificates.build({
          events: events1,
          receipt: {
            issuerId: last.payload.issuerId,
            receiptCount: receipts.length,
            tailHash: ReceiptChain.hashOf(last.payload),
          },
          issuedAt: '2026-11-07T00:00:00.000Z',
        }),
        receipts,
      },
      {
        events: events2,
        certificate: (
          await import('../../src/receipts.ts')
        ).ExecutionCertificates.build({
          events: events2,
          issuedAt: '2026-11-07T00:00:00.000Z',
        }),
      },
    ],
    exportedAt: '2026-11-07T00:00:00.000Z',
  });
  return { signed: await AuditBundles.sign(bundle, signer), signer };
};

test('m20-delivery-roundtrip：gzip+加密+分片的交付物解码后复核通过且摘要不变', async () => {
  const { signed, signer } = await buildSigned();
  const trustStore = { 'delivery-kid': signer.publicSpki() };
  const artifact = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, {
    gzip: true,
    passphrase: 'correct horse battery staple',
    shardBytes: 128,
  });
  assert.equal(artifact.manifest.kind, 'audit-delivery');
  assert.ok(artifact.manifest.encoding.gzip && artifact.manifest.encoding.encrypted);
  assert.ok(artifact.manifest.parts.length > 1, '小分片必须真的切出多片');
  const restored = AuditDeliveries.decode(
    artifact.manifest,
    artifact.parts,
    { passphrase: 'correct horse battery staple' },
  ) as unknown as SignedAuditBundle;
  const verdict = AuditBundles.verify(restored, { trustStore });
  assert.equal(verdict.ok, true, `解码后复核必须通过：${JSON.stringify(verdict.problems)}`);
  // 摘要口径：包体摘要（锚定）不受交付编码影响。
  assert.equal(AuditBundles.digest('bundle' in restored ? restored.bundle : restored), AuditBundles.digest(signed.bundle));
});

test('m20-delivery-tamper：单片被改 → 分片摘要不符，fail-closed 拒绝解码', async () => {
  const { signed } = await buildSigned();
  const artifact = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, {
    gzip: false,
    shardBytes: 200,
  });
  const victim = artifact.parts[1]!;
  const flipped = new Uint8Array(victim.bytes);
  flipped[0] = flipped[0]! ^ 0xff;
  const tampered = artifact.parts.map((part) =>
    part.name === victim.name ? { name: part.name, bytes: flipped } : part,
  );
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, tampered, {}),
    /AUDIT_DELIVERY_PART_MISMATCH.*sha256 不符/,
    '传输级篡改必须被分片摘要拦截',
  );
});

test('m20-delivery-auth：口令错误 / 缺失 → GCM 认证失败，不产出「看起来可用」的对象', async () => {
  const { signed } = await buildSigned();
  const artifact = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, {
    passphrase: 'right-passphrase',
  });
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, artifact.parts, { passphrase: 'wrong' }),
    /AUDIT_DELIVERY_AUTH_FAILED/,
  );
  assert.throws(
    () => AuditDeliveries.decode(artifact.manifest, artifact.parts, {}),
    /AUDIT_DELIVERY_AUTH_FAILED.*口令/,
    '加密交付缺口令必须明确报错，而不是解出垃圾',
  );
});

test('m20-delivery-compression：重复性事件流 gzip 真实收缩（>50%）', async () => {
  const { signed } = await buildSigned();
  const raw = Buffer.from(JSON.stringify(signed), 'utf8');
  const artifact = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, { gzip: true });
  assert.ok(
    artifact.manifest.payloadBytes < raw.length / 2,
    `重复性交付应显著收缩：编码 ${String(artifact.manifest.payloadBytes)}B vs 原始 ${String(raw.length)}B`,
  );
});

test('m20-delivery-unsigned：裸包（未签名）同样可编码交付并还原', async () => {
  const { signed } = await buildSigned();
  const artifact = AuditDeliveries.encode(signed.bundle as unknown as Record<string, unknown>, {
    gzip: true,
    passphrase: 'p',
  });
  const restored = AuditDeliveries.decode(artifact.manifest, artifact.parts, { passphrase: 'p' }) as {
    bundle: unknown;
  };
  assert.equal('signature' in restored, false, '编码不添加签名——裸包进裸包出');
  const verdict = AuditBundles.verify(restored as never, {});
  assert.equal(verdict.ok, true, `未签名包复核（无信任根）应通过：${JSON.stringify(verdict.problems)}`);
});

test('m20-delivery-cli：manifest+分片（口令）与 .gz 单文件两种形态零出网复核', async () => {
  const { signed, signer } = await buildSigned();
  const trustStore = { 'delivery-kid': signer.publicSpki() };
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-delivery-cli-'));
  try {
    // 形态一：加密 + 分片交付（manifest + parts + trust）。
    const encrypted = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, {
      gzip: true,
      passphrase: 'cli-passphrase',
      shardBytes: 256,
    });
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(encrypted.manifest, null, 2)}\n`);
    for (const part of encrypted.parts) {
      writeFileSync(join(dir, part.name), part.bytes);
    }
    writeFileSync(join(dir, 'trust.json'), `${JSON.stringify(trustStore, null, 2)}\n`);
    const ok = execFileSync(
      process.execPath,
      [
        'scripts/verifyBundle.ts',
        join(dir, 'manifest.json'),
        join(dir, 'trust.json'),
        '--passphrase=cli-passphrase',
      ],
      { encoding: 'utf8', cwd: process.cwd() },
    );
    assert.match(ok, /复核通过/);

    // 形态二：仅 gzip 的单文件（bundle.json.gz 语义——用 manifest 单片形态承载）。
    const gzOnly = AuditDeliveries.encode(signed as unknown as Record<string, unknown>, { gzip: true });
    writeFileSync(join(dir, 'manifest2.json'), `${JSON.stringify(gzOnly.manifest, null, 2)}\n`);
    for (const part of gzOnly.parts) {
      writeFileSync(join(dir, part.name), part.bytes);
    }
    const ok2 = execFileSync(
      process.execPath,
      ['scripts/verifyBundle.ts', join(dir, 'manifest2.json'), join(dir, 'trust.json')],
      { encoding: 'utf8', cwd: process.cwd() },
    );
    assert.match(ok2, /复核通过/);

    // 反例：口令错误 → CLI 退出码 1。
    let failed = false;
    try {
      execFileSync(
        process.execPath,
        [
          'scripts/verifyBundle.ts',
          join(dir, 'manifest.json'),
          join(dir, 'trust.json'),
          '--passphrase=nope',
        ],
        { encoding: 'utf8', cwd: process.cwd(), stdio: 'pipe' },
      );
    } catch (error) {
      failed = true;
      assert.equal((error as { status?: number }).status, 1, '复核失败退出码 1');
    }
    assert.ok(failed, '口令错误必须复核失败');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
