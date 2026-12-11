/**
 * wave6 清扫 · 加密与身份残余（Ed25519 身份 / 公钥工具 / 加密保险库）。
 *
 * 覆盖既有判据未走到的出口：
 *  - `Ed25519AgentIdentity`：导入 PKCS#8 私钥、断言信封的四类拒绝与新鲜度窗口、
 *    授权头；
 *  - `Ed25519PublicKey`：ssh blob 结构非法、DER/PEM 双路径、验签失败；
 *  - `CryptoVault`：密钥文件读取失败 fail-closed、257 条密文缓存淘汰、增删查列。
 *
 * 全部使用 `attestkern-cov-w-` 临时目录与内存 KV 桩，不触网、不起子进程。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { Ed25519AgentIdentity } from '../../../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';
import { Ed25519PublicKey } from '../../../../src/kernel/util/ed25519PublicKey.ts';
import { CryptoVault } from '../../../../src/kernel/adapters/vault/cryptoVault.ts';
import type { KvPort } from '../../../../src/contracts/ports/memory/kv/kvPort.ts';

const roots: string[] = [];

/** 新建独立临时根。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-w-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** 内存 KV 桩。 */
class MemoryKv {
  public readonly name = 'memory-kv';
  public closed = false;

  private readonly entries = new Map<string, string>();

  public async get(key: string): Promise<string | undefined> {
    return this.entries.get(key);
  }

  public async set(key: string, value: string): Promise<void> {
    this.entries.set(key, value);
  }

  public async delete(key: string): Promise<boolean> {
    return this.entries.delete(key);
  }

  public async has(key: string): Promise<boolean> {
    return this.entries.has(key);
  }

  public async keys(): Promise<readonly string[]> {
    return [...this.entries.keys()];
  }

  public async list(prefix = ''): Promise<readonly { key: string; value: string }[]> {
    return [...this.entries]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value }));
  }

  public async close(): Promise<void> {
    this.closed = true;
  }
}

test('Ed25519AgentIdentity：导入 PKCS#8 私钥复用同一身份；签名/验签/授权头', () => {
  const material = Ed25519AgentIdentity.generateAgentKeyMaterial('runtime-fixed');
  const identity = new Ed25519AgentIdentity({
    agentRuntimeId: 'runtime-fixed',
    privateKeyPkcs8Base64: material.privateKeyPkcs8Base64,
  });
  assert.equal(identity.runtimeId(), 'runtime-fixed');
  assert.equal(identity.publicKeySsh(), material.publicKeySsh);
  const signature = identity.sign('payload');
  assert.equal(identity.verify('payload', signature), true);
  assert.equal(identity.verify('tampered', signature), false);
  assert.equal(identity.verify('payload', 'not-base64!!'), false);
  assert.match(identity.authorizationHeader('task-1'), /^AgentAssertion /u);

  const generated = new Ed25519AgentIdentity();
  assert.match(generated.runtimeId(), /^attestkern-[0-9a-f]{16}$/u);
});

test('Ed25519AgentIdentity.verifyAssertion：字段缺失/验签失败/超窗/坏 JSON 全 fail-closed', () => {
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'rt' });
  const fresh = identity.signAssertion('task');
  assert.deepEqual(identity.verifyAssertion(fresh)?.taskId, 'task');

  const badJson = Buffer.from('not json', 'utf8').toString('base64url');
  assert.equal(identity.verifyAssertion(badJson), null);

  const missing = Buffer.from(JSON.stringify({ agent_runtime_id: 'rt' }), 'utf8').toString('base64url');
  assert.equal(identity.verifyAssertion(missing), null);

  const payload = 'rt:task:2000-01-01T00:00:00.000Z';
  const envelope = {
    agent_runtime_id: 'rt',
    task_id: 'task',
    timestamp: '2000-01-01T00:00:00.000Z',
    signature: identity.sign(payload),
  };
  const encoded = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
  assert.equal(identity.verifyAssertion(encoded), null, '缺省 ±5 分钟窗口拒绝旧断言');
  assert.equal(identity.verifyAssertion(encoded, { maxAgeMs: 0 })?.taskId, 'task', '显式关闭窗口');

  const badSig = { ...envelope, signature: identity.sign('other') };
  assert.equal(
    identity.verifyAssertion(Buffer.from(JSON.stringify(badSig), 'utf8').toString('base64url'), {
      maxAgeMs: 0,
    }),
    null,
  );

  const badTime = { ...envelope, timestamp: 'not-a-date' };
  assert.equal(
    identity.verifyAssertion(Buffer.from(JSON.stringify(badTime), 'utf8').toString('base64url'), {
      maxAgeMs: 1000,
    }),
    null,
  );
});

test('Ed25519PublicKey：ssh blob 结构非法与 DER/PEM 双路径验签', () => {
  assert.match(String(Ed25519PublicKey.decodeSsh('ssh-rsa AAAA')), /不支持的公钥格式/u);
  assert.match(String(Ed25519PublicKey.decodeSsh('ssh-ed25519 AAAA')), /blob 过短/u);
  const badStructure = Buffer.alloc(8);
  badStructure.writeUInt32BE(99, 0);
  assert.match(
    String(Ed25519PublicKey.decodeSsh(`ssh-ed25519 ${badStructure.toString('base64')}`)),
    /结构非法/u,
  );

  const keys = generateKeyPairSync('ed25519');
  const spkiDer = keys.publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const pem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const payload = 'hello';
  const signature = cryptoSign(null, Buffer.from(payload, 'utf8'), keys.privateKey).toString('base64url');
  assert.equal(Ed25519PublicKey.verifyMaterial(payload, signature, spkiDer), true, 'DER 路径');
  assert.equal(Ed25519PublicKey.verifyMaterial(payload, signature, pem), true, 'PEM 路径');
  assert.equal(
    Ed25519PublicKey.verifyMaterial(payload, signature, spkiDer, 'base64url'),
    true,
    '显式 base64url',
  );
  assert.equal(Ed25519PublicKey.verifyMaterial(payload, signature, 'not-a-key'), false);
  assert.equal(Ed25519PublicKey.verifyMaterial(payload, 'bad', spkiDer), false);
  assert.equal(Ed25519PublicKey.verifyMaterial(payload, signature, 'ssh-ed25519 bad'), false);

  const ssh = new Ed25519AgentIdentity().publicKeySsh();
  const identityPayload = 'x';
  const identity = new Ed25519AgentIdentity();
  assert.equal(Ed25519PublicKey.verify(identityPayload, identity.sign('x'), identity.publicKeySsh()), true);
  assert.equal(Ed25519PublicKey.verify(identityPayload, identity.sign('y'), identity.publicKeySsh()), false);
  assert.equal(Ed25519PublicKey.verify(identityPayload, identity.sign('x'), 'nope'), false);
  assert.match(ssh, /^ssh-ed25519 /u);
});

test('CryptoVault：内存 KV 上的增删查列 + 密钥文件读取失败 fail-closed', async () => {
  const root = rootOf();
  const keyFile = join(root, 'vault.key');
  writeFileSync(keyFile, 'passphrase-for-tests', 'utf8');
  const kv = new MemoryKv();
  const vault = new CryptoVault({ kv: kv as unknown as KvPort, keyFile, envVar: 'NO_SUCH_VAULT_ENV' });

  await vault.setSecret('a', 'secret-a');
  assert.equal(await vault.getSecret('a'), 'secret-a');
  assert.equal(await vault.getSecret('missing'), undefined);
  assert.equal(await vault.hasSecret('a'), true);
  assert.deepEqual(await vault.listSecrets(), ['a']);
  assert.equal(await vault.deleteSecret('a'), true);
  assert.equal(await vault.deleteSecret('a'), false);

  const blocked = join(root, 'key-dir');
  mkdirSync(blocked);
  const failClosed = new CryptoVault({
    kv: new MemoryKv() as unknown as KvPort,
    keyFile: blocked,
    envVar: 'NO_SUCH_VAULT_ENV',
  });
  await assert.rejects(failClosed.setSecret('x', 'y'), /EISDIR|目录|illegal|read/u);
});

test('CryptoVault：密文缓存超过 256 条按插入序淘汰，仍可从 KV 解密', async () => {
  const root = rootOf();
  const keyFile = join(root, 'vault.key');
  writeFileSync(keyFile, 'passphrase-for-tests', 'utf8');
  const kv = new MemoryKv();
  const vault = new CryptoVault({ kv: kv as unknown as KvPort, keyFile, envVar: 'NO_SUCH_VAULT_ENV' });
  for (let index = 0; index < 257; index += 1) {
    await vault.setSecret(`k${String(index)}`, `v${String(index)}`);
  }
  assert.equal(await vault.getSecret('k0'), 'v0', '被淘汰的缓存条目从 KV 重新解密');
  assert.equal(await vault.getSecret('k256'), 'v256');
  await vault.close();
  assert.equal(kv.closed, true);
});
