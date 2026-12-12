/**
 * vault 主密钥落盘硬化（2026-12-12 CR5 P2 / R5-p24-3）。
 *
 * 判据：
 *  - 首次使用**独占创建**（wx）：并发首用不会互相覆盖，落败者回读胜者密钥，双方密文互解；
 *  - 密钥文件**形态校验**：空文件 / 多令牌内容 fail-closed，且绝不覆盖已存在的文件；
 *  - 已存在但读不出内容时给出可行动文案（区分「密钥文件坏了」与「口令不对」）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { CryptoVault } from '../../src/kernel/adapters/vault/cryptoVault.ts';
import { MemoryKv } from '../../src/kernel/adapters/kv/memoryKv.ts';

const roots: string[] = [];
const makeKeyFile = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-vault-key-'));
  roots.push(root);
  return join(root, 'vault.key');
};

/** 保证测试不读到宿主环境里的同名主密钥。 */
const envVar = 'ATTESTKERN_TEST_VAULT_KEY_ABSENT';

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('并发首用（无密钥文件）：独占创建生效，落败者回读胜者密钥 ⇒ 双方密文互解', async () => {
  const keyFile = makeKeyFile();
  const kv = new MemoryKv();
  const first = new CryptoVault({ kv, keyFile, envVar });
  const second = new CryptoVault({ kv, keyFile, envVar });

  await Promise.all([first.setSecret('a', 'secret-a'), second.setSecret('b', 'secret-b')]);

  // 两实例必须落到同一把主密钥：否则其中一条密文永久不可解（旧实现正是这样）。
  assert.equal(await first.getSecret('b'), 'secret-b');
  assert.equal(await second.getSecret('a'), 'secret-a');
  // 自动生成的密钥是 32 字节 hex。
  assert.match(readFileSync(keyFile, 'utf8').trim(), /^[0-9a-f]{64}$/u);
});

test('密钥文件已存在且合法：直接复用（不覆盖、不重新生成）', async () => {
  const keyFile = makeKeyFile();
  writeFileSync(keyFile, `${'f'.repeat(64)}\n`, 'utf8');
  const kv = new MemoryKv();
  const vault = new CryptoVault({ kv, keyFile, envVar });
  await vault.setSecret('a', 'v');
  assert.equal(await vault.getSecret('a'), 'v');
  assert.equal(readFileSync(keyFile, 'utf8').trim(), 'f'.repeat(64), '既有密钥文件不得被覆盖');
});

test('密钥文件为空：fail-closed 且不覆盖文件（空文件 ≠ 首次使用）', async () => {
  const keyFile = makeKeyFile();
  writeFileSync(keyFile, '   \n', 'utf8');
  const vault = new CryptoVault({ kv: new MemoryKv(), keyFile, envVar });

  await assert.rejects(vault.setSecret('a', 'v'), /主密钥文件为空/u);
  assert.equal(readFileSync(keyFile, 'utf8'), '   \n', '空文件不得被自动生成覆盖');
});

test('密钥文件形态非法（多个令牌）：fail-closed 并指出形态约束', async () => {
  const keyFile = makeKeyFile();
  writeFileSync(keyFile, 'first-token second-token\n', 'utf8');
  const vault = new CryptoVault({ kv: new MemoryKv(), keyFile, envVar });

  await assert.rejects(vault.setSecret('a', 'v'), /形态非法/u);
  assert.equal(readFileSync(keyFile, 'utf8'), 'first-token second-token\n');
});
