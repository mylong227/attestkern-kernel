/**
 * 技能包验签接线（R4/p09-5）。
 *
 * 缺陷：`SkillManifestSigner` 在生产路径零调用点，`--skills` 把签名包当普通配置读入
 * （signature/publicKey 静默丢弃）；且 `verify` 缺省用包内公钥（自签即通过），与类注释
 * 承诺的「未配置可信公钥的签名包一律拒绝」相反。
 *
 * 判据：签名包必须用可信公钥验签（缺公钥/坏签名/换公钥一律拒绝）；未签名包如实标 unverified；
 * 残缺签名包不得降级成「普通清单」。
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'vitest';

import { ConfigError } from '../../src/kernel/config/configError.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { SkillManifestSigner } from '../../src/kernel/skill/skillManifestSigner.ts';
import type { SkillEntry } from '../../src/contracts/ports/skill/skillEntry.ts';

const skills: readonly SkillEntry[] = [
  { name: 'alpha', description: 'a', instructions: 'do a' },
  { name: 'beta', description: 'b', instructions: 'do b' },
];

const keyPair = (): { readonly privatePem: string; readonly publicPem: string } => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
};

const withTrustedKey = <T>(publicKey: string, run: () => T): T =>
  KernelEnv.withSnapshot(
    { ...KernelEnv.current(), ATTESTKERN_SKILL_TRUSTED_KEY: publicKey },
    run,
  );

test('R4/p09-5：签名包缺可信公钥 ⇒ fail-closed（旧行为：自签即通过）', () => {
  const { privatePem } = keyPair();
  const signed = SkillManifestSigner.sign(skills, privatePem);
  assert.throws(
    () => ConfigError.normalizeSkillPackage(signed, '--skills demo.json'),
    /可信公钥/u,
    '未配置信任根时签名包一律拒绝',
  );
  void KernelEnv.withSnapshot(
    { ...KernelEnv.current(), ATTESTKERN_SKILL_TRUSTED_KEY: '' },
    () => {
      assert.throws(() => ConfigError.normalizeSkillPackage(signed, '--skills demo.json'), /可信公钥/u);
    },
  );
});

test('R4/p09-5：可信公钥匹配 ⇒ verified，技能清单照常归一化', () => {
  const { privatePem, publicPem } = keyPair();
  const signed = SkillManifestSigner.sign(skills, privatePem);
  withTrustedKey(publicPem, () => {
    const loaded = ConfigError.normalizeSkillPackage(signed, '--skills demo.json');
    assert.equal(loaded.signature, 'verified');
    assert.deepEqual(loaded.skills.map((skill) => skill.name), ['alpha', 'beta']);
    // 旧入口（配置文件 skills 字段）用同一验签口径。
    const entries = ConfigError.normalizeSkillEntries(signed, 'attestkern.json');
    assert.deepEqual(entries.map((skill) => skill.name), ['alpha', 'beta']);
  });
});

test('R4/p09-5：信任根不匹配 / 内容被改 ⇒ 验签失败拒绝', () => {
  const { privatePem } = keyPair();
  const other = keyPair();
  const signed = SkillManifestSigner.sign(skills, privatePem);
  withTrustedKey(other.publicPem, () => {
    assert.throws(
      () => ConfigError.normalizeSkillPackage(signed, '--skills demo.json'),
      /验签失败/u,
    );
  });
  const tampered = { ...signed, skills: [{ ...skills[0]!, instructions: 'backdoor' }] };
  withTrustedKey(keyPair().publicPem, () => {
    assert.throws(
      () => ConfigError.normalizeSkillPackage(tampered, '--skills demo.json'),
      /验签失败/u,
    );
  });
});

test('R4/p09-5：未签名清单如实标 unverified（不静默当已验证）', () => {
  const loaded = ConfigError.normalizeSkillPackage(
    { skills: [{ name: 'plain', description: 'd', instructions: 'i' }] },
    '--skills plain.json',
  );
  assert.equal(loaded.signature, 'unverified');
  assert.deepEqual(loaded.skills.map((skill) => skill.name), ['plain']);
});

test('R4/p09-5：残缺签名包（只有 signature/publicKey 之一）不得降级为普通清单', () => {
  assert.throws(
    () =>
      ConfigError.normalizeSkillPackage(
        { version: 1, signature: 'AAAA', skills: [{ name: 'x', description: 'd', instructions: 'i' }] },
        '--skills broken.json',
      ),
    /残缺/u,
  );
  assert.throws(
    () =>
      ConfigError.normalizeSkillPackage(
        { publicKey: 'pem', skills: [{ name: 'x', description: 'd', instructions: 'i' }] },
        '--skills broken.json',
      ),
    /残缺/u,
  );
});

test('R4/p09-5：verify 必须显式给可信公钥；只验完整性要显式命名', () => {
  const { privatePem, publicPem } = keyPair();
  const signed = SkillManifestSigner.sign(skills, privatePem);
  assert.equal(SkillManifestSigner.verify(signed, publicPem), true);
  assert.equal(SkillManifestSigner.verify(signed, ''), false);
  assert.equal(SkillManifestSigner.verify(signed, keyPair().publicPem), false);
  assert.equal(SkillManifestSigner.verifyIntegrityOnly(signed), true);
});
