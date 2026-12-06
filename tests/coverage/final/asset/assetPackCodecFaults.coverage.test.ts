/**
 * 分域覆盖率收口 · asset：验签期异常路径（故障注入）。
 *
 * `node:crypto.verify` 在入参形状异常/底层 provider 故障时会抛错；`AssetPackCodec.verify`
 * 必须把这类异常收敛为 `bad-signature` 结论（fail-closed），而不是把裸异常抛给安装流水线。
 * 用 `vi.doMock` 注入抛错的 verify，覆盖该 catch 分支（不静默吞掉：原因带进 reason）。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const manifestFor = (identity: {
  runtimeId: () => string;
  publicKeySsh: () => string;
}) => ({
  format: 'omniharness-asset-pack' as const,
  version: 1 as const,
  name: 'pack',
  publisher: { runtimeId: identity.runtimeId(), publicKeySsh: identity.publicKeySsh() },
  issuedAt: '2026-12-06T00:00:00.000Z',
  assets: [{ schemaKind: 'demo-op', name: 'op', asset: { name: 'op' } }],
});

afterEach(() => {
  vi.doUnmock('node:crypto');
  vi.resetModules();
});

test('AssetPackCodec.verify：验签底层抛错 ⇒ 收敛为 bad-signature 结论', async () => {
  vi.resetModules();
  vi.doMock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
      ...actual,
      verify: (): boolean => {
        throw new Error('crypto-verify-boom');
      },
    };
  });
  try {
    const { AssetPackCodec } = await import(
      '../../../../src/kernel/asset/assetPackCodec.ts'
    );
    const { Ed25519AgentIdentity } = await import(
      '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts'
    );
    const publisher = new Ed25519AgentIdentity();
    const signed = AssetPackCodec.sign(manifestFor(publisher), publisher);
    const verdict = AssetPackCodec.verify(signed);
    assert.equal(verdict.ok, false);
    if (!verdict.ok) {
      assert.match(verdict.reason, /bad-signature:crypto-verify-boom/u);
    }
  } finally {
    vi.doUnmock('node:crypto');
    vi.resetModules();
  }
});
