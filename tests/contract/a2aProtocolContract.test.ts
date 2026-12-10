import assert from 'node:assert/strict';
import { test } from 'vitest';
import { exportSPKI, generateKeyPair, FlattenedSign } from 'jose';
import { A2aProtocol, A2aCardVerifier } from '../../src/protocols-public.ts';
import type { A2aAgentCard } from '../../src/protocols-public.ts';
import { Jcs } from '../../src/receipts.ts';

const cardOf = (): A2aAgentCard => ({
  name: 'eval-agent', description: 'Evaluation agent', version: '1.0.0',
  supportedInterfaces: [{ url: 'https://agent.example/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: false }, defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
  skills: [{ id: 'echo', name: 'Echo', description: 'Echoes text', tags: ['text'] }],
});
const sign = async (card: A2aAgentCard, alg = 'ES256'): Promise<{ card: A2aAgentCard; key: string }> => {
  const pair = await generateKeyPair(alg, { extractable: true });
  const signature = await new FlattenedSign(Buffer.from(Jcs.serialize(card))).setProtectedHeader({ alg, kid: 'test-key', typ: 'JOSE' }).sign(pair.privateKey);
  return { card: { ...card, signatures: [{ protected: signature.protected!, signature: signature.signature }] }, key: await exportSPKI(pair.publicKey) };
};

test('A2A 1.0 标准方法全部放行；旧方法及缺失版本一律拒绝', () => {
  for (const method of ['SendMessage', 'SendStreamingMessage', 'GetTask', 'ListTasks', 'CancelTask', 'SubscribeToTask', 'CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig', 'ListTaskPushNotificationConfigs', 'DeleteTaskPushNotificationConfig', 'GetExtendedAgentCard']) assert.equal(A2aProtocol.normalizeMethod(method), method);
  for (const method of ['tasks/send', 'message/send', 'tasks/get', 'agent/authenticatedExtendedCard', 'unknown']) assert.equal(A2aProtocol.normalizeMethod(method), undefined);
  for (const version of [undefined, '', '0.3', '2.0', '1.0.0']) assert.equal(A2aProtocol.negotiateVersion(version), undefined);
  assert.equal(A2aProtocol.negotiateVersion(' 1.0 '), '1.0');
  assert.equal(A2aProtocol.routeTenant(undefined, undefined), 'default');
  assert.equal(A2aProtocol.routeTenant('a', undefined), undefined);
  assert.equal(A2aProtocol.routeTenant('a', ['a']), 'a');
});

test('标准 signatures 验签；篡改、错钥、未签名及旧卡片失败', async () => {
  const signed = await sign(cardOf());
  assert.equal((await A2aCardVerifier.verify(signed.card, signed.key)).name, 'eval-agent');
  await assert.rejects(A2aCardVerifier.verify({ ...signed.card, name: 'modified' }, signed.key), { code: 'VERIFICATION_FAILED' });
  const other = await sign(cardOf());
  await assert.rejects(A2aCardVerifier.verify(signed.card, other.key), { code: 'VERIFICATION_FAILED' });
  await assert.rejects(A2aCardVerifier.verify(cardOf(), signed.key), { code: 'VERIFICATION_FAILED' });
  await assert.rejects(A2aCardVerifier.verify('header.payload.signature', signed.key), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(A2aCardVerifier.verify({ protocolVersion: '1.0', name: 'old', url: 'https://old' }, signed.key), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(A2aCardVerifier.verify({ ...signed.card, supportedInterfaces: [{ url: 'https://old', protocolBinding: 'JSONRPC', protocolVersion: '0.3' }] }, signed.key), { code: 'INVALID_ARGUMENT' });
});

test('显式 optional false 参与签名，空重复字段省略；多签名至少一条可信', async () => {
  const signed = await sign(cardOf(), 'EdDSA');
  const card = { ...signed.card, capabilities: { streaming: false, extensions: [] } };
  assert.equal((await A2aCardVerifier.verify(card, signed.key)).capabilities['streaming'], false);
  const invalid = { protected: Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'unknown' })).toString('base64url'), signature: 'invalid' };
  assert.equal((await A2aCardVerifier.verify({ ...card, signatures: [invalid, ...card.signatures!] }, signed.key)).name, card.name);
  await assert.rejects(A2aCardVerifier.verify(card, 'not-a-key'), { code: 'VERIFICATION_FAILED' });
});
