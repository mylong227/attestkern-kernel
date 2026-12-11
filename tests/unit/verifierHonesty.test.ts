/**
 * 验证器诚实标记矩阵（M52 安全边界二轮）：「没查」必须如实报告——
 * 全仓验证器的统一口径是 `signatureChecked:false` / 机读问题码，绝不静默 ok:true。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TaintAttestationBuilder } from '../../src/kernel/security/taintAttestationBuilder.ts';
import { DisclosurePacks } from '../../src/kernel/receipts/disclosurePack/disclosurePacks.ts';
import { EnvelopeSignature } from '../../src/kernel/receipts/envelopeSignature.ts';
import type { TaintAttestation } from '../../src/contracts/ports/security/contextTaint/taintAttestation.ts';
import type { TaintProblemCode } from '../../src/contracts/ports/security/contextTaint/taintProblemCode.ts';
import type { DisclosurePack } from '../../src/contracts/ports/receipts/disclosurePack.ts';
import type { ReceiptSignature } from '../../src/contracts/ports/receipts/actionReceipt.ts';

const attestation = (withSignature: boolean): TaintAttestation =>
  ({
    ctaVersion: '1.0',
    invocationId: 'inv-1',
    parentTraceRef: 'trace-1',
    sessionId: 'sess-honesty',
    issuerId: 'iss-1',
    iat: Math.floor(Date.now() / 1000) - 10,
    exp: Math.floor(Date.now() / 1000) + 600,
    taintLatticeLevel: 2,
    systemPromptDigest: 'a'.repeat(64),
    dataPlaneMerkleRoot: 'b'.repeat(64),
    ...(withSignature
      ? { signature: { alg: 'EdDSA', kid: 'iss-1', value: 'AA==' } }
      : {}),
  }) as unknown as TaintAttestation;

test('TaintAttestationBuilder.verify：带签名但无验证器 ⇒ SIGNATURE_UNCHECKED（不再静默 ok:true）', () => {
  const verdict = TaintAttestationBuilder.verify(attestation(true), { signer: undefined });
  const codes = verdict.problems.map((problem: { readonly code: TaintProblemCode }) => problem.code);
  assert.equal(verdict.ok, false, 'signed attestation without verifier must NOT pass');
  assert.ok(codes.includes('SIGNATURE_UNCHECKED'), `codes: ${JSON.stringify(codes)}`);
});

test('TaintAttestationBuilder.verify：真正未签名的信封按原语义通过（无签名 ⇒ 无需验签）', () => {
  const verdict = TaintAttestationBuilder.verify(attestation(false), { signer: undefined });
  assert.equal(verdict.ok, true);
});

test('DisclosurePacks.verify：无信封签名 ⇒ ok:true（m18 结构复核）但 signatureChecked:false（诚实标记）', () => {
  const pack: DisclosurePack = {
    kind: 'disclosure-pack',
    version: 1,
    exportedAt: new Date().toISOString(),
    sessions: [
      {
        sessionId: 'sess-1',
        certificate: { version: 1, sessionId: 'sess-1', eventCount: 0, eventRoot: 'c'.repeat(64), issuedAt: new Date().toISOString() },
        disclosed: [],
      },
    ],
  } as unknown as DisclosurePack;
  const verdict = DisclosurePacks.verify(pack, { trustStore: undefined });
  // 2026-11-13 二轮修复语义：无签名包是 m18 文档化的结构复核模式（ok 语义不变），
  // 诚实标记改为 verdict.signatureChecked=false——「没查」如实可见但不破坏公开契约。
  assert.equal(verdict.ok, true, 'unsigned pack stays structurally verifiable (m18 contract)');
  assert.equal(verdict.signatureChecked, false, 'honesty marker: no signature verification happened');
});

test('EnvelopeSignature.verify：alg 标签不是 EdDSA ⇒ 直接 SIGNATURE_INVALID（标签不再形同虚设）', () => {
  const signature: ReceiptSignature = { alg: 'ES256', kid: 'kid-1', value: 'AA==' };
  const verdict = EnvelopeSignature.verify({ a: 1 }, signature, {});
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 'SIGNATURE_INVALID');
  assert.ok(verdict.detail.includes('EdDSA'));
});
