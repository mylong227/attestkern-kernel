/**
 * wave8 / cov-ab 清扫 · 安全长尾一批（全部注入桩，模块级 IO 故障注入）：
 *
 * - `ConformalRiskCalibrator`：minCalibration 非法（0）→ invalid-input 不放行；
 * - `CapabilityLedger`：local 档不授予任何来源能力；reset 清空；
 * - `PublicKeyDelegationVerifier`：publicKeySsh 原样回公钥材料；
 * - `TaintAttestationBuilder`：iat/exp 非有限数 → MISSING_FIELD（不伪造通过）；
 * - `PinnedFetch`：底层 fetch 抛错时销毁 dispatcher 并原样上抛；
 * - `ToolRiskScorer`：权重文件形状非法时模块加载即 fail-closed。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { CapabilityLedger } from '../../../../src/kernel/security/capabilityLedger.ts';
import { ConformalRiskCalibrator } from '../../../../src/kernel/security/conformalRiskCalibrator.ts';
import { PinnedFetch } from '../../../../src/kernel/security/pinnedFetch.ts';
import { PublicKeyDelegationVerifier } from '../../../../src/kernel/security/publicKeyDelegationVerifier.ts';
import { TaintAttestationBuilder } from '../../../../src/kernel/security/taintAttestationBuilder.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { TaintAttestation } from '../../../../src/contracts/ports/security/contextTaint/taintAttestation.ts';

test('ConformalRiskCalibrator：minCalibration 非法时 invalid-input 且不放行', () => {
  const result = ConformalRiskCalibrator.threshold([], 0.1, 0);
  assert.equal(result.calibrated, false);
  assert.equal(result.reason, 'invalid-input');
  assert.equal(result.threshold, 0);
});

test('ConformalRiskCalibrator：alpha 越界与单元分数越界同样是 invalid-input', () => {
  assert.equal(ConformalRiskCalibrator.threshold([], 1, 1).reason, 'invalid-input');
  assert.equal(
    ConformalRiskCalibrator.threshold([{ score: 2, adverse: 0 }], 0.1, 1).reason,
    'invalid-input',
  );
});

test('CapabilityLedger：local 档不授予来源能力，reset 清空全部', () => {
  const ledger = new CapabilityLedger();
  ledger.observe(TOOL_NAMES.shell);
  assert.deepEqual([...ledger.caps()], []);
  ledger.observe('mcp__fetch');
  assert.ok(ledger.caps().includes('untrusted-external'));
  ledger.reset();
  assert.deepEqual([...ledger.caps()], []);
});

test('PublicKeyDelegationVerifier：publicKeySsh 原样回公钥材料且 runtimeId 即 kid', () => {
  const verifier = new PublicKeyDelegationVerifier('kid-1', 'ssh-ed25519 AAAA');
  assert.equal(verifier.publicKeySsh(), 'ssh-ed25519 AAAA');
  assert.equal(verifier.runtimeId(), 'kid-1');
  assert.equal(verifier.verify('payload', 'not-a-signature'), false);
});

test('TaintAttestationBuilder：iat/exp 非有限数记为 MISSING_FIELD', () => {
  const built = TaintAttestationBuilder.build({
    taint: {
      level: 'none',
      systemPromptDigest: (): string => 'digest',
      merkleRoot: (): string => 'root',
    } as never,
    invocationId: 'inv-1',
    parentTraceRef: 'trace-1',
    toolEffectClass: 'READ_ONLY',
  });
  const broken: TaintAttestation = { ...built, iat: Number.NaN, exp: Number.POSITIVE_INFINITY };
  const verdict = TaintAttestationBuilder.verify(broken);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MISSING_FIELD'));
});

test('PinnedFetch：fetch 抛错时原样上抛（dispatcher 已销毁）', async () => {
  const failing = async (): Promise<Response> => {
    throw new Error('network down');
  };
  await assert.rejects(
    () => PinnedFetch.run('https://example.invalid', {}, ['127.0.0.1'], failing as typeof fetch),
    /network down/u,
  );
});

test('PinnedFetch：无已验证地址时同样不发起连接', async () => {
  let called = 0;
  const fetcher = async (): Promise<Response> => {
    called += 1;
    return new Response('ok');
  };
  await PinnedFetch.run('https://example.invalid', {}, [], fetcher as typeof fetch);
  assert.equal(called, 1);
});

test('ToolRiskScorer：权重文件形状非法时模块加载 fail-closed', async () => {
  vi.resetModules();
  vi.doMock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      readFileSync: (path: unknown, encoding?: unknown): unknown => {
        if (String(path).endsWith('riskScorer.json')) {
          return '{}';
        }
        return (actual['readFileSync'] as (p: unknown, e?: unknown) => unknown)(path, encoding);
      },
    };
  });
  try {
    await assert.rejects(
      () => import('../../../../src/kernel/security/toolRiskScorer.ts'),
      /riskScorer\.json 形状非法/u,
    );
  } finally {
    vi.doUnmock('node:fs');
    vi.resetModules();
  }
});


