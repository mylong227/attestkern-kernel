/** 自由文本凭据打码（2026-11-07 审计 P1-1 回归）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SecretRedactor } from '../../src/kernel/util/secretRedactor.ts';

test('redactText：厂商令牌 / 私钥块 / Bearer / 键值赋值都被遮', () => {
  const cases = [
    'OPENAI_KEY=sk-abcdefghijklmnopqrstuvwxyz123456',
    'aws AKIAIOSFODNN7EXAMPLE',
    'github ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature',
    'google AIzaSyA1234567890abcdefghijklmnopqrstuv',
    '{"password": "hunter2hunter2"}',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----',
  ];
  for (const raw of cases) {
    const out = SecretRedactor.redactText(raw);
    assert.ok(out.includes(SecretRedactor.MASK), `未打码：${raw} -> ${out}`);
    assert.ok(!out.includes('hunter2hunter2'));
    assert.ok(!out.includes('AKIAIOSFODNN7EXAMPLE'));
  }
});

test('redactText：普通文本零误伤（短值/普通单词不动）', () => {
  const text = 'token: none\npassword: short\nthis is a normal sentence with secret sauce';
  assert.equal(SecretRedactor.redactText(text), text);
  assert.equal(SecretRedactor.redactText(''), '');
});

test('redactText：保留键名与引号形态，只有值被替换', () => {
  assert.equal(
    SecretRedactor.redactText('api_key = "abcdefgh12345678"'),
    `api_key = "${SecretRedactor.MASK}"`,
  );
});
