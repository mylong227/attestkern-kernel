import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';

import type { WasmPolicyBundle } from '../../src/contracts/ports/security/authzen/wasmPolicyBundle.ts';
import type { AuthZenRequest } from '../../src/contracts/ports/security/authzen/authZenRequest.ts';
import type { IsolationRequest } from '../../src/contracts/ports/runtime/isolation/isolationRequest.ts';
import type { IsolationResult } from '../../src/contracts/ports/runtime/isolation/isolationResult.ts';
import type { WasmRunnerPort } from '../../src/contracts/ports/security/authzen/wasmRunnerPort.ts';
import { WasmPolicyEvaluator } from '../../src/kernel/adapters/policy/wasmPolicyEvaluator.ts';
import { AuthZenFloorPolicy } from '../../src/kernel/adapters/policy/authZenFloorPolicy.ts';

const verifyPolicy = {
  trustedRootDigest: 'c'.repeat(64), identity: 'ci@example.com', issuer: 'https://issuer.example', requireTlog: true,
};
const request: AuthZenRequest = {
  subject: { id: 'u', roles: ['operator'], tenant: 'acme' },
  action: { name: 'tool:invoke' },
  resource: { type: 'tool', id: 'shell' },
  context: { requestId: 'r', timestamp: '2026-12-16T10:00:00Z' },
};
/** moduleBytes 就是 payload：DSSE payload 必须逐字节等于模块字节。 */
const moduleBytes = Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0, 1, 2, 3]);
const pinned = createHash('sha256').update(moduleBytes).digest('hex');
const bundleOf = (bytes = moduleBytes, digest = pinned): WasmPolicyBundle => ({
  bundle: {
    mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
    dsseEnvelope: {
      payloadType: 'application/vnd.in-toto+json',
      payload: Buffer.from(bytes).toString('base64'),
      signatures: [{ sig: 'c2ln' }],
    },
    verificationMaterial: {
      certificate: `subject=${verifyPolicy.identity}; issuer=${verifyPolicy.issuer}`,
      trustRootDigest: verifyPolicy.trustedRootDigest,
      tlogEntries: [{ logIndex: 1, logId: 'd'.repeat(64), inclusionProof: {}, integratedTime: 1 }],
    },
  },
  moduleBytes: bytes,
  pinnedSha256: digest,
  verifyPolicy,
  policyVersion: 'wasm-v1',
});
/** 假执行器：按决策码回包，或模拟 trap 拒绝。 */
const runnerOf = (value: string): WasmRunnerPort => ({
  run: async <T>(_req: IsolationRequest<T>): Promise<IsolationResult<T>> =>
    ({ ok: true, value: value as T, level: 'wasm' }),
});
const trapRunner: WasmRunnerPort = {
  run: async () => ({ ok: false, denied: { code: 'trap', level: 'wasm', reason: 'memory access out of bounds' } }),
};
const verifySig = (): boolean => true;
const verifyTlog = (): boolean => true;

test('P1-E wasm 策略：验签+钉住+白名单决策码 → 正常裁决并保留版本/摘要', async () => {
  for (const [code, expected] of [['permit', 'permit'], ['deny', 'deny'], ['ask', 'ask'], [' PERMIT ', 'permit']] as const) {
    const verdict = await new WasmPolicyEvaluator(bundleOf(), verifySig, verifyTlog, runnerOf(code)).evaluate(request);
    assert.equal(verdict.decision, expected);
    assert.equal(verdict.status, 'matched');
    assert.equal(verdict.policyVersion, 'wasm-v1');
    assert.equal(verdict.policyHash, pinned);
  }
});

test('P1-E wasm 策略 fail-closed：字节篡改/DSSE payload 不符/摘要不符 → deny', async () => {
  // 执行解释器返回 permit，但字节钉住门禁必须先挡住。
  const good = runnerOf('permit');
  const tampered = Uint8Array.from([...moduleBytes, 99]);
  const base = bundleOf();
  const cases = [
    bundleOf(tampered), // 字节变了但钉住摘要仍是旧值 → 摘要不符
    bundleOf(moduleBytes, 'f'.repeat(64)), // 钉住摘要不符
    // 重放攻击：模块字节与摘要都换成新的，但 DSSE payload 仍是旧签名的内容 → payload 逐字节不符
    { ...bundleOf(tampered, createHash('sha256').update(tampered).digest('hex')),
      bundle: { ...base.bundle, dsseEnvelope: {
        ...base.bundle.dsseEnvelope, payload: Buffer.from(moduleBytes).toString('base64'),
      } } },
  ];
  for (const bundle of cases) {
    const verdict = await new WasmPolicyEvaluator(bundle, verifySig, verifyTlog, good).evaluate(request);
    assert.equal(verdict.decision, 'deny');
    assert.equal(verdict.status, 'error');
    assert.match(verdict.reasons[0] ?? '', /TAMPERED/);
  }
});

test('P1-E wasm 策略 fail-closed：bundle 验签失败 → deny（不执行策略模块）', async () => {
  let called = 0;
  const counting: WasmRunnerPort = { run: async () => { called += 1; return { ok: true, value: 'permit' as never, level: 'wasm' }; } };
  const wrongPolicy = { ...verifyPolicy, identity: 'attacker@example.com' };
  const bundle = { ...bundleOf(), verifyPolicy: wrongPolicy };
  const verdict = await new WasmPolicyEvaluator(bundle, verifySig, verifyTlog, counting).evaluate(request);
  assert.equal(verdict.decision, 'deny');
  assert.equal(verdict.status, 'error');
  assert.match(verdict.reasons[0] ?? '', /UNVERIFIED/);
  assert.equal(called, 0, '验签不过绝不执行 wasm');
});

test('P1-E wasm 策略 fail-closed：执行被拒/trap/非法决策码/no fuel → deny', async () => {
  const denied = await new WasmPolicyEvaluator(bundleOf(), verifySig, verifyTlog, trapRunner).evaluate(request);
  assert.equal(denied.decision, 'deny');
  assert.match(denied.reasons[0] ?? '', /EXEC_DENIED/);
  const invalid = await new WasmPolicyEvaluator(bundleOf(), verifySig, verifyTlog, runnerOf('exploit')).evaluate(request);
  assert.equal(invalid.decision, 'deny');
  assert.match(invalid.reasons[0] ?? '', /DECISION_INVALID/);
  const noFuel = await new WasmPolicyEvaluator({ ...bundleOf(), fuel: 0 }, verifySig, verifyTlog, runnerOf('permit')).evaluate(request);
  assert.equal(noFuel.decision, 'deny');
  assert.match(noFuel.reasons[0] ?? '', /INVALID/);
});

test('P1-E wasm 策略 fail-closed：四元组属性缺失直接 deny，不触碰执行器', async () => {
  let called = 0;
  const counting: WasmRunnerPort = { run: async () => { called += 1; return { ok: true, value: 'permit' as never, level: 'wasm' }; } };
  const bad = { ...request, context: { requestId: 'r', timestamp: 'not-a-date' } };
  const verdict = await new WasmPolicyEvaluator(bundleOf(), verifySig, verifyTlog, counting).evaluate(bad);
  assert.equal(verdict.decision, 'deny');
  assert.match(verdict.reasons[0] ?? '', /REQUEST_INVALID/);
  assert.equal(called, 0);
});

test('P1-E wasm 策略 fail-closed：包形状/模块字节/payload 非法 → deny', async () => {
  const good = runnerOf('permit');
  const malformed = [
    null,
    'not-an-object',
    { ...bundleOf(), pinnedSha256: 'BAD' },
    { ...bundleOf(), moduleBytes: 'not-bytes' },
    { ...bundleOf(), moduleBytes: new Uint8Array(0) },
    { ...bundleOf(), fuel: 0 },
  ];
  for (const bundle of malformed) {
    const verdict = await new WasmPolicyEvaluator(bundle as never, verifySig, verifyTlog, good).evaluate(request);
    assert.equal(verdict.decision, 'deny');
    assert.match(verdict.reasons[0] ?? '', /INVALID/);
  }
  // digest 正确但 DSSE payload 缺失/非 base64 → 字节钉住不过。
  const noPayload = { ...bundleOf(), bundle: { ...bundleOf().bundle, dsseEnvelope: {
    ...bundleOf().bundle.dsseEnvelope, payload: '!!!not-base64!!!',
  } } };
  const verdict = await new WasmPolicyEvaluator(noPayload, verifySig, verifyTlog, good).evaluate(request);
  assert.equal(verdict.decision, 'deny');
  assert.match(verdict.reasons[0] ?? '', /TAMPERED/);
});

test('P1-E wasm 策略接入 floor：floor deny 时 wasm permit 不得放宽；floor permit 时采用 wasm', async () => {
  const floorPermit = { evaluate: () => ({ decision: 'permit' as const, status: 'matched' as const, reasons: [], policyVersion: 'floor', policyHash: '1'.repeat(64) }) };
  const floorDeny = { evaluate: () => ({ decision: 'deny' as const, status: 'matched' as const, reasons: [], policyVersion: 'floor', policyHash: '1'.repeat(64) }) };
  const wasmPermit = new WasmPolicyEvaluator(bundleOf(), verifySig, verifyTlog, runnerOf('permit'));
  const combined = await new AuthZenFloorPolicy(floorDeny, wasmPermit, { expectedPolicyHash: pinned }).decide(request);
  assert.equal(combined.effective, 'deny', 'floor 已拒绝，外部 wasm permit 不得放宽');
  assert.equal(combined.externalWouldBe, 'permit');
  const allowed = await new AuthZenFloorPolicy(floorPermit, wasmPermit, { expectedPolicyHash: pinned }).decide(request);
  assert.equal(allowed.effective, 'permit');
});
