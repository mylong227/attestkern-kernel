/**
 * A2A v1.0 对齐契约测试（R6）：方法名映射 / 版本协商 / 租户路由 / AgentCard JWS 验签。
 *
 * 全部确定性：Ed25519 现场生成、时间不参与断言；无网络（jose 本地验签）。
 * 机检判据（RESEARCH-A §3 R6）：JWS 验签正反用例；旧方法名映射测试。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';

import { A2aProtocol } from '../../src/protocols-public.ts';
import { A2aCardVerifier } from '../../src/protocols-public.ts';
import { ErrorCode, OmniError } from '../../src/contracts/public.ts';

const cardOf = (): Record<string, unknown> => ({
  protocolVersion: '1.0',
  name: 'eval-agent',
  url: 'https://agent.example/a2a',
  capabilities: { streaming: true },
  defaultInputModes: ['text'],
  defaultOutputModes: ['text'],
});

const signedCardOf = async (payload: Record<string, unknown>): Promise<{ jws: string; spki: string }> => {
  const pair = await generateKeyPair('EdDSA', { extractable: true });
  const jws = await new SignJWT(payload)
    .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
    .sign(pair.privateKey);
  return { jws, spki: await exportSPKI(pair.publicKey) };
};

test('R6 方法名映射：tasks/send → message/send；未知方法 undefined（fail-closed）', () => {
  assert.equal(A2aProtocol.normalizeMethod('tasks/send'), 'message/send');
  assert.equal(A2aProtocol.normalizeMethod('message/send'), 'message/send');
  assert.equal(A2aProtocol.normalizeMethod('tasks/get'), 'tasks/get');
  assert.equal(A2aProtocol.normalizeMethod('message/unknown'), undefined);
  assert.equal(A2aProtocol.normalizeMethod('agent/unknown'), undefined);
});

test('R6 版本协商：A2A-Version 缺省 1.0；越界版本拒（fail-closed）', () => {
  assert.equal(A2aProtocol.negotiateVersion(undefined), '1.0');
  assert.equal(A2aProtocol.negotiateVersion(''), '1.0');
  assert.equal(A2aProtocol.negotiateVersion('1.0'), '1.0');
  assert.equal(A2aProtocol.negotiateVersion(' 1.0 '), '1.0');
  assert.equal(A2aProtocol.negotiateVersion('0.3'), undefined, 'v0.3 线格式已退役，必须拒');
  assert.equal(A2aProtocol.negotiateVersion('2.0'), undefined);
});

test('R6 租户路由：未配置清单只收缺省租户；配置后越权租户拒（fail-closed）', () => {
  assert.equal(A2aProtocol.routeTenant(undefined, undefined), 'default');
  assert.equal(A2aProtocol.routeTenant('acme', undefined), undefined, '单租户部署拒绝声明租户');
  assert.equal(A2aProtocol.routeTenant(undefined, ['acme']), undefined, '配置多租户后缺省租户不再放行');
  assert.equal(A2aProtocol.routeTenant('acme', ['acme', 'beta']), 'acme');
  assert.equal(A2aProtocol.routeTenant('evil', ['acme']), undefined);
  assert.equal(A2aProtocol.routeTenant(' acme ', ['acme']), 'acme', '空白归一化后命中');
});

test('R6 AgentCard JWS 验签：正例通过；错钥/篡改 payload/版本越界各 fail-closed', async () => {
  const { jws, spki } = await signedCardOf(cardOf());
  const card = await A2aCardVerifier.verify(jws, spki);
  assert.equal(card.protocolVersion, '1.0');
  assert.equal(card.name, 'eval-agent');
  assert.equal(card.url, 'https://agent.example/a2a');

  const wrong = await generateKeyPair('EdDSA', { extractable: true });
  await assert.rejects(
    A2aCardVerifier.verify(jws, await exportSPKI(wrong.publicKey)),
    (error: unknown) => error instanceof OmniError && error.code === ErrorCode.VERIFICATION_FAILED,
    '错钥验签必须失败',
  );

  const tampered = await signedCardOf({ ...cardOf(), name: 'spoofed' });
  await assert.rejects(
    A2aCardVerifier.verify(tampered.jws, spki),
    (error: unknown) => error instanceof OmniError && error.code === ErrorCode.VERIFICATION_FAILED,
    'payload 与签名不匹配必须失败',
  );

  const oldVersion = await signedCardOf({ ...cardOf(), protocolVersion: '0.3' });
  await assert.rejects(
    A2aCardVerifier.verify(oldVersion.jws, oldVersion.spki),
    (error: unknown) => error instanceof OmniError && error.code === ErrorCode.INVALID_ARGUMENT,
    'v0.3 卡即使验签通过也必须按版本越界拒绝',
  );

  await assert.rejects(
    A2aCardVerifier.verify(jws, 'not-a-pem'),
    (error: unknown) => error instanceof OmniError && error.code === ErrorCode.INVALID_ARGUMENT,
    '公钥不可导入按参数错误拒',
  );
});
