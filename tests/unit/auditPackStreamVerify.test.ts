/**
 * 回执存档的流式复核（2026-11-10 启动峰值收尾）。
 *
 * `AuditPacks.verifyFile` 逐行复核：内存不随链长增长，但结论必须与整包复核同等严格
 * （链连续、payload 哈希、签名验签）；篡改中间条必须判红。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { JoseReceiptSigner } from '../../src/kernel/receipts/anchors/joseSigner/joseReceiptSigner.ts';
import { AuditPacks } from '../../src/kernel/receipts/auditPack/auditPacks.ts';
import { ReceiptChain } from '../../src/kernel/receipts/receiptChain.ts';

test('verifyFile：流式复核链+签名通过，篡改中间条判红', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-audit-stream-'));
  const path = join(root, 'receipts.jsonl');
  try {
    const signer = await JoseReceiptSigner.create({ kid: 'stream-kid' });
    const chain = new ReceiptChain({ issuerId: 'stream-issuer', signer, persistPath: path });
    for (let i = 0; i < 30; i += 1) {
      await chain.append({
        sessionId: 's',
        action: { kind: 'tool_call', toolName: 'nop', argsDigest: `d-${String(i)}`, ok: true },
      });
    }
    const trustStore = { 'stream-kid': signer.publicSpki() };
    const okVerdict = AuditPacks.verifyFile(path, 'stream-issuer', trustStore);
    assert.equal(okVerdict.ok, true, okVerdict.problems.map((p) => p.code).join(','));
    assert.equal(okVerdict.receiptCount, 30);
    assert.equal(okVerdict.tailHash, chain.tailHash());
    assert.equal(okVerdict.problemsTruncated, false);

    // 篡改第 10 条 payload（后续前驱哈希仍指向旧哈希 ⇒ 链断 + 签名不符）。
    const lines = (await readFile(path, 'utf8')).split('\n').filter((line) => line !== '');
    const tampered = JSON.parse(lines[9] ?? '{}') as {
      payload: { action: { argsDigest: string } };
    };
    tampered.payload.action.argsDigest = 'evil';
    lines[9] = JSON.stringify(tampered);
    await writeFile(path, `${lines.join('\n')}\n`, 'utf8');
    const badVerdict = AuditPacks.verifyFile(path, 'stream-issuer', trustStore);
    assert.equal(badVerdict.ok, false, '篡改必须判红');
    assert.ok(badVerdict.problems.some((problem) => problem.code === 'CHAIN_BREAK' || problem.code === 'PAYLOAD_HASH_MISMATCH' || problem.code === 'SIGNATURE_INVALID'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
