/**
 * 加密层的 KDF 升级与 fail-closed（2026-11-07 审计 P1-2/P1-3 回归）。
 *
 * A. 新格式用 scrypt 派生；旧 SHA-256 密文仍可解（迁移不丢历史数据）；
 * B. 记忆加密没有持久密钥源时必须启动失败，而不是用进程内随机密钥静默丢数据；
 * C. Vault / Codec 共用同一密封器（不再各手写一套 AES-GCM）。
 */
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { CryptoVault } from '../../src/kernel/adapters/vault/cryptoVault.ts';
import { AesGcmTextCodec } from '../../src/kernel/adapters/memory/aesGcmTextCodec.ts';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';

test('CryptoVault：旧 SHA-256 派生密文仍可解密（升级不丢历史数据）', async () => {
  const kv = new MemoryKv();
  const keyEnv = 'M26_TEST_VAULT_LEGACY_KEY';
  process.env[keyEnv] = 'legacy-passphrase';
  try {
    const legacyKey = createHash('sha256').update('legacy-passphrase', 'utf8').digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
    const encrypted = Buffer.concat([cipher.update('old-secret', 'utf8'), cipher.final()]);
    const payload = `${iv.toString('base64')}:${encrypted.toString('base64')}:${cipher.getAuthTag().toString('base64')}`;
    await kv.set('legacy', payload);

    const vault = new CryptoVault({ kv, envVar: keyEnv });
    assert.equal(await vault.getSecret('legacy'), 'old-secret');
    // 新写入走 scrypt 派生，仍可被同实例解出。
    await vault.setSecret('fresh', 'new-secret');
    assert.equal(await vault.getSecret('fresh'), 'new-secret');
  } finally {
    delete process.env[keyEnv];
  }
});

test('AesGcmTextCodec：无持久密钥源 ⇒ fail-closed（拒绝随机密钥静默丢记忆）', () => {
  const codec = new AesGcmTextCodec({ envVar: 'M26_TEST_MEMORY_KEY_MISSING' });
  assert.throws(() => codec.encode('x'), /没有密钥源/u);
  assert.throws(() => codec.decode('a:b:c'), /没有密钥源/u);
});

test('AesGcmTextCodec：密钥文件自动生成后可跨实例解密（roundtrip）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-memory-codec-'));
  const keyFile = join(dir, 'memory.key');
  try {
    const writer = new AesGcmTextCodec({ envVar: 'M26_TEST_MEMORY_KEY_FILE', keyFile });
    const sealed = writer.encode('remember me');
    const reader = new AesGcmTextCodec({ envVar: 'M26_TEST_MEMORY_KEY_FILE', keyFile });
    assert.equal(reader.decode(sealed), 'remember me');
    assert.throws(() => reader.decode('not-a-payload'), /损坏/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
