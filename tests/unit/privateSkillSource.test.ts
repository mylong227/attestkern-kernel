/**
 * 私有技能源判据（`PrivateSkillSource`，L0 → L1，2026-11-08）。
 *
 * 分发层的信任模型：**能验者不能伪造**（Ed25519 非对称），无签名一律 `community`，
 * 严格档只收 `verified`。本套用例钉住：
 *  1. 可信密钥签名 ⇒ `verified` 且被安装；不可信密钥 ⇒ `untrusted-publisher`；
 *  2. 篡改清单 ⇒ `signature-invalid`；
 *  3. 无签名：严格档拒、宽松档收并标 `community`（绝不因"能用"提档）；
 *  4. 缺清单 / 超体积 / 超包数 都**拒绝且可归因**（超包数必须抛错，不能静默返回空源）。
 */
import assert from 'node:assert/strict';
import { sign as cryptoSign, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { BundleCodec, BUNDLE_MANIFEST_ENTRY } from '../../src/kernel/plugin/bundleCodec.ts';
import { PluginBundler, type BundleManifest } from '../../src/kernel/plugin/pluginBundler.ts';
import { PrivateSkillSource } from '../../src/kernel/plugin/privateSkillSource.ts';
import { Zip } from '../../src/kernel/plugin/zip.ts';

/** 四字节大端长度。 */
const u32 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value, 0);
  return buffer;
};

/** 生成 Ed25519 密钥对 + `ssh-ed25519` 公钥文本。 */
const ed25519 = (): { privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']; ssh: string } => {
  const pair = generateKeyPairSync('ed25519');
  const der = pair.publicKey.export({ type: 'spki', format: 'der' });
  const raw = Buffer.from(der).subarray(der.length - 32);
  const algorithm = Buffer.from('ssh-ed25519', 'utf8');
  const blob = Buffer.concat([u32(algorithm.length), algorithm, u32(raw.length), raw]);
  return { privateKey: pair.privateKey, ssh: `ssh-ed25519 ${blob.toString('base64')} test@fixture` };
};

/** 造一个包（zip store + bundle.json）。 */
const bundleBytes = (manifest: BundleManifest): Buffer =>
  Zip.zipStore([{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest), 'utf8') }]);

/** 清单正文（未签名）。 */
const baseManifest = (): BundleManifest => ({ name: 'team-skill', version: '1.0.0', plugins: [], patches: [] });

/**
 * 用给定私钥签清单。
 * @param manifest 清单（可先带 publisherPublicKey）
 * @param privateKey Ed25519 私钥
 * @returns 含签名的清单
 */
const signManifest = (
  manifest: BundleManifest,
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
): BundleManifest => {
  const canonical = PluginBundler.canonicalManifestOf(manifest);
  const signature = cryptoSign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
  return { ...manifest, signatureEd25519: signature };
};

/** 在临时源目录里跑回调（可写多个包）。 */
const withSource = (
  packages: Record<string, Buffer>,
  run: (sourceDir: string) => Promise<void> | void,
  options: { readonly maxBundles?: number; readonly maxBundleBytes?: number } = {},
): Promise<void> | void => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-skill-source-'));
  const sourceDir = join(dir, 'source');
  mkdirSync(sourceDir, { recursive: true });
  for (const [name, bytes] of Object.entries(packages)) writeFileSync(join(sourceDir, name), bytes);
  const done = async (): Promise<void> => {
    try {
      await run(sourceDir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  void options;
  return done();
};

test('可信密钥签名 ⇒ verified 且被安装', async () => {
  const key = ed25519();
  const manifest = signManifest({ ...baseManifest(), publisherPublicKey: key.ssh }, key.privateKey);
  await withSource({ 'a.ohb': bundleBytes(manifest) }, async (sourceDir) => {
    const installed: string[] = [];
    const source = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [key.ssh],
      strict: true,
      install: async ({ manifest: installedManifest }) => {
        installed.push(installedManifest.name);
      },
    });
    const report = await source.sync();
    assert.deepEqual(report.installed, ['team-skill']);
    assert.deepEqual(report.refused, []);
    assert.equal(report.entries[0]?.tier, 'verified');
    assert.equal(report.entries[0]?.signatureKind, 'ed25519');
    assert.deepEqual(installed, ['team-skill']);
  });
});

test('签名有效但发布者不在信任根 ⇒ untrusted-publisher，不安装', async () => {
  const signer = ed25519();
  const other = ed25519();
  const manifest = signManifest({ ...baseManifest(), publisherPublicKey: signer.ssh }, signer.privateKey);
  await withSource({ 'a.ohb': bundleBytes(manifest) }, async (sourceDir) => {
    const source = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [other.ssh],
      strict: true,
      install: async () => {
        assert.fail('不应安装不可信发布者的包');
      },
    });
    const report = await source.sync();
    assert.deepEqual(report.refused, ['team-skill']);
    assert.equal(report.entries[0]?.code, 'untrusted-publisher');
    assert.equal(report.entries[0]?.accepted, false);
  });
});

test('清单被篡改 ⇒ signature-invalid（验签在信任根之前）', async () => {
  const key = ed25519();
  const signed = signManifest({ ...baseManifest(), publisherPublicKey: key.ssh }, key.privateKey);
  const tampered: BundleManifest = { ...signed, version: '9.9.9' };
  await withSource({ 'a.ohb': bundleBytes(tampered) }, async (sourceDir) => {
    const source = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [key.ssh],
      strict: true,
      install: async () => undefined,
    });
    const report = await source.sync();
    assert.equal(report.entries[0]?.code, 'signature-invalid');
    assert.equal(report.entries[0]?.accepted, false);
  });
});

test('无签名：严格档拒（unsigned-strict），宽松档收但标 community', async () => {
  await withSource({ 'a.ohb': bundleBytes(baseManifest()) }, async (sourceDir) => {
    const strict = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [],
      strict: true,
      install: async () => undefined,
    });
    const strictReport = await strict.list();
    assert.equal(strictReport[0]?.code, 'unsigned-strict');
    assert.equal(strictReport[0]?.accepted, false);

    const loose = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [],
      strict: false,
      install: async () => undefined,
    });
    const looseReport = await loose.sync();
    assert.deepEqual(looseReport.installed, ['team-skill']);
    assert.equal(looseReport.entries[0]?.tier, 'community');
    assert.equal(looseReport.entries[0]?.accepted, true);
  });
});

test('缺清单 ⇒ manifest-missing；超体积 ⇒ size-limit（先 stat 再读）', async () => {
  const noManifest = Zip.zipStore([{ name: 'index.js', data: Buffer.from('x', 'utf8') }]);
  await withSource({ 'a.ohb': noManifest }, async (sourceDir) => {
    const source = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [],
      strict: false,
      install: async () => undefined,
    });
    const entries = await source.list();
    assert.equal(entries[0]?.code, 'manifest-missing');
  });
  await withSource({ 'a.ohb': bundleBytes(baseManifest()) }, async (sourceDir) => {
    const source = new PrivateSkillSource({
      sourceDir,
      trustedPublicKeys: [],
      strict: false,
      maxBundleBytes: 10,
      install: async () => undefined,
    });
    const entries = await source.list();
    assert.equal(entries[0]?.code, 'size-limit');
  });
});

test('超包数上限 ⇒ 抛错（不得静默返回空源）', async () => {
  await withSource(
    { 'a.ohb': bundleBytes(baseManifest()), 'b.ohb': bundleBytes(baseManifest()) },
    async (sourceDir) => {
      const source = new PrivateSkillSource({
        sourceDir,
        trustedPublicKeys: [],
        strict: false,
        maxBundles: 1,
        install: async () => undefined,
      });
      await assert.rejects(async () => source.list(), /包数超限/u);
    },
  );
});

test('源目录不存在 ⇒ 空源（新团队不是错误）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-skill-empty-'));
  try {
    const source = new PrivateSkillSource({
      sourceDir: join(dir, 'missing'),
      trustedPublicKeys: [],
      strict: true,
      install: async () => undefined,
    });
    assert.deepEqual(source.list(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('包内清单可被共享读取器读出（两处口径一致）', async () => {
  const key = ed25519();
  const manifest = signManifest({ ...baseManifest(), publisherPublicKey: key.ssh }, key.privateKey);
  await withSource({ 'a.ohb': bundleBytes(manifest) }, async (sourceDir) => {
    const read = BundleCodec.readManifestJson(join(sourceDir, 'a.ohb'));
    assert.equal(read.ok, true);
    assert.equal((read.ok ? (read.json as { name?: string }) : {}).name, 'team-skill');
  });
});
