/**
 * 凭据打码的字段覆盖面判据（2026-11-08 审计 P2：providerKeys/signingKey/hmacKey/privateKey 漏遮）。
 *
 * 缺陷回顾：`SecretRedactor` 的键名正则只有 apiKey/token/secret/password/credential/authorization，
 * 于是 `providerKeys`（FileConfig 厂商标识→Key 表）、`signingKey`、`hmacKey`、`privateKey`
 * 这类字段被**明文**回显到 `--dump-config` / 服务端配置回传 / 诊断输出里。
 *
 * 反向约束：`monkey` / `keyboard` 这类普通单词不得被 `key` 后缀规则误伤。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SecretRedactor } from '../../src/kernel/util/secretRedactor.ts';

const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----';

test('redact：providerKeys / signingKey / hmacKey / privateKey 全部遮掉（无 sk-/PEM 残留）', () => {
  const original = {
    apiKey: 'sk-live-abcdefghijklmnopqrstuvwxyz',
    providerKeys: { openai: 'sk-provider-openai-1234567890', anthropic: 'sk-ant-1234567890abcdef' },
    providerKeysDpapi: { openai: 'dpapi-blob-1234567890' },
    signingKey: PEM,
    hmacKey: 'hmac-secret-value-1234567890',
    privateKey: PEM,
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    encryptionKey: 'enc-key-material-1234567890',
    vault_key: 'vault-material-1234567890',
  };
  const out = SecretRedactor.redact(original) as Record<string, unknown>;
  const serialized = JSON.stringify(out);
  assert.ok(!serialized.includes('sk-live-'), `apiKey 未遮：${serialized}`);
  assert.ok(!serialized.includes('sk-provider-'), `providerKeys 未遮：${serialized}`);
  assert.ok(!serialized.includes('sk-ant-'), `providerKeys 未遮：${serialized}`);
  assert.ok(!serialized.includes('dpapi-blob-'), `providerKeysDpapi 未遮：${serialized}`);
  assert.ok(!serialized.includes('BEGIN PRIVATE KEY'), `私钥 PEM 未遮：${serialized}`);
  assert.ok(!serialized.includes('hmac-secret-value'), `hmacKey 未遮：${serialized}`);
  assert.ok(!serialized.includes('enc-key-material'), `encryptionKey 未遮：${serialized}`);
  assert.ok(!serialized.includes('vault-material'), `vault_key 未遮：${serialized}`);
  assert.ok(!serialized.includes('AKIAIOSFODNN7EXAMPLE'), `accessKeyId 未遮：${serialized}`);

  assert.equal(out['apiKey'], SecretRedactor.MASK);
  assert.equal(out['signingKey'], SecretRedactor.MASK);
  assert.equal(out['hmacKey'], SecretRedactor.MASK);
  assert.equal(out['privateKey'], SecretRedactor.MASK);
  // providerKeys 保留厂商标识（便于排障），但每个值都遮掉。
  assert.deepEqual(out['providerKeys'], {
    openai: SecretRedactor.MASK,
    anthropic: SecretRedactor.MASK,
  });
  assert.deepEqual(out['providerKeysDpapi'], { openai: SecretRedactor.MASK });
});

test('redact：普通字段零误伤（monkey / keyboard 原样保留）', () => {
  const original = { monkey: 'x', keyboard: 'y', hotkey: 'z', traceId: 't' };
  const out = SecretRedactor.redact(original) as Record<string, unknown>;
  assert.deepEqual(out, original);
});

test('redactText：signing_key / hmac_key / private_key 赋值形态也被打码', () => {
  for (const raw of [
    'signing_key: "abcdefgh12345678"',
    'hmac_key = abcdefgh12345678',
    'private_key: "abcdefgh12345678"',
  ]) {
    const out = SecretRedactor.redactText(raw);
    assert.ok(!out.includes('abcdefgh12345678'), `未打码：${raw} -> ${out}`);
    assert.ok(out.includes(SecretRedactor.MASK), `未使用占位符：${raw} -> ${out}`);
  }
});
