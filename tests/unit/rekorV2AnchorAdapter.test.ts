import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RekorV2AnchorAdapter } from '../../src/kernel/adapters/receipts/rekorV2AnchorAdapter.ts';
import { TransparencyCheckpointRecorder } from '../../src/kernel/receipts/evidence/transparencyCheckpointRecorder.ts';
import { SigstoreBundleVerifier } from '../../src/kernel/receipts/evidence/sigstoreBundleVerifier.ts';
import type { RekorV2Transport } from '../../src/contracts/ports/receipts/rekorV2Transport.ts';
import type { ReceiptChainPort } from '../../src/contracts/ports/receipts/receiptChainPort.ts';
import type { ActionReceipt } from '../../src/contracts/ports/receipts/actionReceipt.ts';

const hash = 'a'.repeat(64);
const checkpoint = JSON.stringify({
  log: 'rekor.sigstore.dev',
  logIndex: 4163431,
  checkpointHash: 'b'.repeat(64),
});

test('默认传输只接受绑定本批摘要的有效回执，畸形响应不能冒充确认', async () => {
  // 本地 data URL 经过实际 fetch 与 JSON 解码，不访问外部日志服务。
  const receipt = { payloadHash: hash, anchors: [
    { kind: 'rekor', value: checkpoint, anchoredAt: '2026-12-18T00:00:00.000Z' },
  ] };
  const data = JSON.stringify({ receipts: [receipt, { ...receipt, payloadHash: 'd'.repeat(64) }] });
  const verified = new RekorV2AnchorAdapter({ endpoint: 'data:application/json,' + encodeURIComponent(data) });
  assert.deepEqual(await verified.anchor([hash]), [receipt]);
  const invalid = new RekorV2AnchorAdapter({ endpoint: 'data:application/json,broken' });
  assert.deepEqual(await invalid.anchor([hash]), []);
});

/** 返回成功 JSON 的假传输。 */
const transportOf = (payload: unknown): RekorV2Transport => ({
  post: async () => ({ ok: true, status: 200, json: async () => payload }),
});

test('RekorV2AnchorAdapter：合法批量响应绑定摘要，远端失败/畸形响应 fail-closed 返回空', async () => {
  const adapter = new RekorV2AnchorAdapter({
    endpoint: 'https://example.invalid/v2/log/entries',
    transport: transportOf({ receipts: [{
      payloadHash: hash,
      anchors: [{ kind: 'rekor', value: checkpoint, anchoredAt: '2026-12-18T00:00:00.000Z' }],
    }] }),
  });
  const receipts = await adapter.anchor([hash]);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]?.payloadHash, hash);
  assert.deepEqual(await new RekorV2AnchorAdapter({
    endpoint: 'x', transport: transportOf({ receipts: 'bad' }),
  }).anchor([hash]), []);
  const failing: RekorV2Transport = {
    post: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  };
  assert.deepEqual(await new RekorV2AnchorAdapter({ endpoint: 'x', transport: failing }).anchor([hash]), []);
  assert.deepEqual(await adapter.anchor(['not-a-hash']), []);
});

test('TransparencyCheckpointRecorder：只回写合法 checkpoint，非法证明不落链', async () => {
  const actions: ActionReceipt[] = [];
  const chain: ReceiptChainPort = {
    append: async (request) => {
      const receipt = {
        payload: { receiptId: `r-${String(actions.length + 1)}`, issuerId: 'i', sessionId: request.sessionId, seq: actions.length + 1, timestamp: '2026-12-18T00:00:00.000Z', previousReceiptHash: '0'.repeat(64), action: request.action },
        signature: null, anchors: [],
      } as unknown as ActionReceipt;
      actions.push(receipt);
      return receipt;
    },
    length: () => actions.length,
    export: () => actions,
  };
  const anchoredAt = '2026-12-18T00:00:00.000Z';
  assert.equal(await TransparencyCheckpointRecorder.record(chain, ' ', [
    { payloadHash: hash, anchors: [{ kind: 'rekor', value: checkpoint, anchoredAt }] },
  ]), 0);
  const written = await TransparencyCheckpointRecorder.record(chain, 'session', [
    { payloadHash: hash, anchors: [
      { kind: 'rekor', value: checkpoint, anchoredAt },
      { kind: 'ots', value: checkpoint, anchoredAt },
      { kind: 'rekor', value: 'not-json', anchoredAt },
      { kind: 'rekor', value: ' ', anchoredAt },
      { kind: 'rekor', value: JSON.stringify({ logIndex: -1 }), anchoredAt },
    ] },
  ]);
  assert.equal(written, 1);
  assert.equal(actions.length, 1);
  const action = (actions[0]?.payload as { action: { kind: string; logIndex: number } }).action;
  assert.equal(action.kind, 'transparency_checkpoint');
  assert.equal(action.logIndex, 4163431);
});

test('SigstoreBundleVerifier：信任根/身份/签名/tlog 任一不满足即 fail-closed', () => {
  const policy = {
    trustedRootDigest: 'c'.repeat(64), identity: 'ci@example.com', issuer: 'https://issuer.example', requireTlog: true,
  };
  const bundle = {
    mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
    dsseEnvelope: {
      payloadType: 'application/vnd.in-toto+json',
      payload: Buffer.from('{"hello":"world"}').toString('base64'),
      signatures: [{ sig: 'c2ln' }],
    },
    verificationMaterial: {
      certificate: `subject=${policy.identity}; issuer=${policy.issuer}`,
      trustRootDigest: policy.trustedRootDigest,
      tlogEntries: [{ logIndex: 1, logId: 'd'.repeat(64), inclusionProof: {}, integratedTime: 1 }],
    },
  };
  let calls = 0;
  const verifySig = (): boolean => { calls += 1; return true; };
  const invalidPolicy = SigstoreBundleVerifier.verify(bundle, { ...policy, identity: ' ' }, verifySig);
  assert.deepEqual(invalidPolicy.reasons, ['INVALID_POLICY']);
  const malformed = SigstoreBundleVerifier.verify({
    ...bundle, dsseEnvelope: { ...bundle.dsseEnvelope, signatures: [] },
  }, policy, verifySig);
  assert.deepEqual(malformed.reasons, ['MALFORMED_BUNDLE']);
  assert.equal(calls, 0, '结构和策略校验失败时不能调用验签端口');

  const unsignedIdentity = SigstoreBundleVerifier.verify({
    ...bundle, verificationMaterial: { trustRootDigest: policy.trustedRootDigest },
  }, policy, verifySig);
  assert.equal(unsignedIdentity.valid, false);
  assert.equal(unsignedIdentity.signatureValid, true);
  assert.deepEqual(unsignedIdentity.reasons, ['IDENTITY_NOT_BOUND', 'MISSING_TLOG', 'TLOG_NOT_VERIFIED']);
  const verifyTlog = (): boolean => true;
  const passed = SigstoreBundleVerifier.verify(bundle, policy, verifySig, verifyTlog);
  assert.equal(passed.valid, true);
  assert.equal(SigstoreBundleVerifier.verify(bundle, policy, verifySig).reasons.includes('TLOG_NOT_VERIFIED'), true);
  assert.equal(SigstoreBundleVerifier.verify(bundle, { ...policy, trustedRootDigest: 'e'.repeat(64) }, verifySig, verifyTlog)
    .reasons.includes('TRUST_ROOT_MISMATCH'), true);
  assert.equal(SigstoreBundleVerifier.verify(bundle, { ...policy, identity: 'attacker@example.com' }, verifySig, verifyTlog)
    .reasons.includes('IDENTITY_NOT_BOUND'), true);
  assert.equal(SigstoreBundleVerifier.verify(bundle, policy, () => false, verifyTlog)
    .reasons.includes('BAD_SIGNATURE'), true);
});
