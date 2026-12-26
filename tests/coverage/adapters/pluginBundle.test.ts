/**
 * 域 A / plugin 补测（一）：zip 与 .ohb 编解码、打包/解包（HMAC + Ed25519）、私有技能源裁决。
 */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

import type { PluginDescriptor } from '../../../src/kernel/plugin/manifest.ts';
import { BUNDLE_MANIFEST_ENTRY, BundleCodec } from '../../../src/kernel/plugin/bundleCodec.ts';
import type { BundleManifest } from '../../../src/kernel/plugin/pluginBundler.ts';
import { PluginBundler } from '../../../src/kernel/plugin/pluginBundler.ts';
import { AtomicFileWriter } from '../../../src/kernel/util/concurrency/atomicFileWriter.ts';
import { PrivateSkillSource } from '../../../src/kernel/plugin/privateSkillSource.ts';
import type { PluginProfile } from '../../../src/kernel/plugin/pluginProfileStore.ts';
import type { PluginRegistry } from '../../../src/kernel/plugin/pluginRegistry.ts';
import { Zip } from '../../../src/kernel/plugin/zip.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-a-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

interface KeyMaterial {
  readonly ssh: string;
  readonly sign: (payload: string) => string;
}

const keyPairOf = (): KeyMaterial => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const raw = der.subarray(der.length - 32);
  const algorithm = Buffer.from('ssh-ed25519', 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(algorithm.length, 0);
  const keyLength = Buffer.alloc(4);
  keyLength.writeUInt32BE(raw.length, 0);
  const blob = Buffer.concat([length, algorithm, keyLength, raw]);
  return {
    ssh: `ssh-ed25519 ${blob.toString('base64')} tester@example`,
    sign: (payload: string) => cryptoSign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64'),
  };
};

const manifestOf = (name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  name,
  version: '0.1.0',
  ...overrides,
});

const writePluginDir = (root: string, name: string): string => {
  const dir = join(root, 'sources', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'attestkern.plugin.json'), JSON.stringify(manifestOf(name)), 'utf8');
  writeFileSync(join(dir, 'index.js'), 'export default {};\n', 'utf8');
  return dir;
};

const registryOf = (records: Readonly<Record<string, PluginDescriptor>>): PluginRegistry =>
  ({
    get: async (name: string) => records[name],
  }) as unknown as PluginRegistry;

const writeBundle = (root: string, name: string, bytes: Buffer): string => {
  const file = join(root, name);
  writeFileSync(file, bytes);
  return file;
};

// ------------------------------ Zip ------------------------------

test('Zip：CRC32 / store 往返 / 畸形包可读拒绝', () => {
  assert.equal(Zip.crc32(Buffer.from('hello')), 0x3610a686);
  const bytes = Zip.zipStore([
    { name: 'a.txt', data: Buffer.from('alpha') },
    { name: 'dir/b.txt', data: Buffer.from('beta') },
  ]);
  const entries = Zip.unzip(bytes);
  assert.deepEqual(
    entries.map((entry) => [entry.name, entry.data.toString()]),
    [
      ['a.txt', 'alpha'],
      ['dir/b.txt', 'beta'],
    ],
  );
  assert.throws(() => Zip.unzip(Buffer.from('not-a-zip')), /缺 EOCD/u);

  const corrupt = Buffer.from(bytes);
  const eocd = corrupt.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  corrupt.writeUInt32LE(0x7fffffff, eocd + 16);
  assert.throws(() => Zip.unzip(corrupt), /中央目录偏移越界/u);

  const badEntry = Buffer.from(bytes);
  badEntry.writeUInt32LE(0x11111111, eocd + 16);
  assert.throws(() => Zip.unzip(badEntry), /越界|损坏/u);
});

// ------------------------------ BundleCodec ------------------------------

test('BundleCodec：正常读取 / 缺文件 / 非 zip / 截断 / 压缩方式 / 非法 JSON 清单', () => {
  const root = makeTempDir();
  const valid = join(root, 'valid.ohb');
  writeFileSync(
    valid,
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify({ name: 'x', version: '1' })) },
      { name: 'plugins/x/index.js', data: Buffer.from('export default {};') },
    ]),
  );
  const read = BundleCodec.readFiles(valid);
  assert.equal(read.ok, true);
  assert.equal(read.ok ? read.files.get('plugins/x/index.js') : undefined, 'export default {};');
  const manifest = BundleCodec.readManifestJson(valid);
  assert.equal(manifest.ok, true);

  const missing = BundleCodec.readFiles(join(root, 'nope.ohb'));
  assert.equal(missing.ok, false);
  const garbage = join(root, 'garbage.bin');
  writeFileSync(garbage, Buffer.from('not a zip at all'));
  assert.match((BundleCodec.readFiles(garbage) as { reason: string }).reason, /不是合法的 \.ohb/u);
  const empty = join(root, 'empty.ohb');
  writeFileSync(empty, Buffer.alloc(0));
  assert.match((BundleCodec.readFiles(empty) as { reason: string }).reason, /未解析到任何条目/u);

  const truncated = join(root, 'truncated.ohb');
  writeFileSync(
    truncated,
    Zip.zipStore([{ name: 'a.txt', data: Buffer.from('data') }]).subarray(0, 35),
  );
  assert.equal(BundleCodec.readFiles(truncated).ok, false);

  const compressedBytes = Zip.zipStore([{ name: 'a.txt', data: Buffer.from('data') }]);
  compressedBytes.writeUInt16LE(8, 8);
  const compressed = join(root, 'compressed.ohb');
  writeFileSync(compressed, compressedBytes);
  assert.match((BundleCodec.readFiles(compressed) as { reason: string }).reason, /压缩方式 8/u);

  const noManifest = join(root, 'no-manifest.ohb');
  writeFileSync(noManifest, Zip.zipStore([{ name: 'README.md', data: Buffer.from('x') }]));
  assert.match(
    (BundleCodec.readManifestJson(noManifest) as { reason: string }).reason,
    /缺 bundle\.json/u,
  );

  const badJson = join(root, 'bad-json.ohb');
  writeFileSync(
    badJson,
    Zip.zipStore([{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('not-json') }]),
  );
  assert.match(
    (BundleCodec.readManifestJson(badJson) as { reason: string }).reason,
    /不是合法 JSON/u,
  );
});

// ------------------------------ PluginBundler ------------------------------

test('PluginBundler：HMAC 打包 / 解包验签 / 错误密钥拒绝 / 补丁层落盘', async () => {
  const workspace = makeTempDir();
  const pluginDir = writePluginDir(workspace, 'alpha');
  const registry = registryOf({
    alpha: {
      manifest: manifestOf('alpha') as never,
      installFrom: { kind: 'path', path: pluginDir },
      source: 'local',
    },
    beta: {
      manifest: manifestOf('beta') as never,
      installFrom: { kind: 'url', url: 'https://example/beta.ohb' },
      source: 'remote',
    },
  });
  const profile: PluginProfile = {
    name: 'My Profile!',
    plugins: ['alpha', 'beta'],
    config: { model: 'mock' },
  };
  const keyFile = join(workspace, 'hmac.key');
  const packed = await PluginBundler.packBundle({
    workspaceDir: workspace,
    profile,
    registry,
    pluginsDir: join(workspace, 'plugins'),
    keyFile,
  });
  assert.match(packed.path, /my-profile-\.ohb$/u);
  assert.equal(typeof packed.manifest.signature, 'string');
  // 2026-12-12 CR2 H1：清单里必须带载荷摘要（files），故只比对来源三元组。
  assert.deepEqual(
    packed.manifest.plugins.map(({ name, from, localPath }) => ({ name, from, ...(localPath === undefined ? {} : { localPath }) })),
    [
      { name: 'alpha', from: 'path', localPath: 'plugins/alpha' },
      { name: 'beta', from: 'path' },
    ],
  );
  assert.ok(
    packed.manifest.plugins[0]?.files?.some((file) => file.path.endsWith('/index.js')) === true,
    '载荷文件摘要必须写进签名清单',
  );
  assert.deepEqual(packed.manifest.patches, [{ key: 'model', value: 'mock' }]);

  const outPlugins = join(workspace, 'out-plugins');
  const unpacked = await PluginBundler.unpackBundle({
    zipPath: packed.path,
    pluginsDir: outPlugins,
    workspaceDir: workspace,
    keyFile,
  });
  assert.deepEqual(unpacked.installed, ['alpha']);
  const sentinel = join(outPlugins, 'alpha', 'previous.txt');
  writeFileSync(sentinel, 'previous');
  const writer = new AtomicFileWriter();
  const installer = new PluginBundler(writer);
  const reinstall = () => installer.unpackBundle({
    zipPath: packed.path, pluginsDir: outPlugins, workspaceDir: workspace, keyFile,
  });
  const rename = writer.renamePathSync.bind(writer);
  const swap = vi.spyOn(writer, 'renamePathSync')
    .mockImplementationOnce((from, to) => rename(from, to))
    .mockImplementationOnce(() => { throw new Error('swap failed'); });
  try {
    await assert.rejects(reinstall(), /swap failed/u);
    assert.equal(readFileSync(sentinel, 'utf8'), 'previous');
  } finally {
    swap.mockRestore();
  }
  assert.deepEqual((await reinstall()).installed, ['alpha']);
  assert.equal(existsSync(sentinel), false);
  assert.equal(readFileSync(join(outPlugins, 'alpha', 'index.js'), 'utf8'), 'export default {};\n');
  assert.match(unpacked.patchFile, /bundle-patches[/\\]my-profile\.json$/u);
  assert.deepEqual(
    JSON.parse(readFileSync(unpacked.patchFile, 'utf8')) as unknown,
    { name: 'My Profile!', patches: [{ key: 'model', value: 'mock' }] },
  );

  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: packed.path,
      pluginsDir: join(workspace, 'other-plugins'),
      workspaceDir: workspace,
      keyFile: join(workspace, 'different.key'),
    }),
    /签名校验失败/u,
  );

  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: join(workspace, 'missing.ohb'),
      pluginsDir: outPlugins,
      workspaceDir: workspace,
    }),
    /bundle 文件不存在/u,
  );
});

test('PluginBundler.packBundle：不可安装来源 / 缺失源目录 ⇒ 可行动错误（R4/p05-4）', async () => {
  const workspace = makeTempDir();
  // ① 来源已标记不可安装（BundledSource 的存在性探测结论）：在复制前就说清原因。
  await assert.rejects(
    PluginBundler.packBundle({
      workspaceDir: workspace,
      profile: { name: 'ghost', plugins: ['ghost'] },
      registry: registryOf({
        ghost: {
          manifest: manifestOf('ghost') as never,
          installFrom: { kind: 'path', path: join(workspace, 'sources', 'ghost') },
          source: 'bundled',
          available: false,
          unavailableReason: '内置插件目录不存在: examples/plugins/ghost（发布物未随本仓库提供）',
        },
      }),
      pluginsDir: join(workspace, 'plugins'),
    }),
    (error: unknown) =>
      (error as { readonly code?: unknown }).code === 'NOT_FOUND' &&
      /打包失败[\s\S]*不可用/u.test((error as Error).message) &&
      /发布物未随本仓库提供/u.test((error as Error).message),
  );

  // ② 描述符自述可用、但目录实际不在 ⇒ copyDir 的 ENOENT 归一为 AttestError（不是裸 ENOENT）。
  await assert.rejects(
    PluginBundler.packBundle({
      workspaceDir: workspace,
      profile: { name: 'vanished', plugins: ['vanished'] },
      registry: registryOf({
        vanished: {
          manifest: manifestOf('vanished') as never,
          installFrom: { kind: 'path', path: join(workspace, 'sources', 'vanished') },
          source: 'local',
        },
      }),
      pluginsDir: join(workspace, 'plugins'),
    }),
    (error: unknown) =>
      (error as { readonly code?: unknown }).code === 'NOT_FOUND' &&
      /源目录不存在或不可读/u.test((error as Error).message),
  );
});

test('PluginBundler：Ed25519 签名 / 信任锚定 / 篡改拒绝 / 缺公钥拒绝', async () => {
  const workspace = makeTempDir();
  const pluginDir = writePluginDir(workspace, 'signed-plugin');
  const registry = registryOf({
    'signed-plugin': {
      manifest: manifestOf('signed-plugin') as never,
      installFrom: { kind: 'path', path: pluginDir },
      source: 'bundled',
    },
  });
  const identity = keyPairOf();
  const packed = await PluginBundler.packBundle({
    workspaceDir: workspace,
    profile: { name: 'signed', plugins: ['signed-plugin'] },
    registry,
    pluginsDir: join(workspace, 'plugins'),
    identity: { publicKeySsh: () => identity.ssh, sign: identity.sign },
  });
  assert.equal(packed.manifest.publisherPublicKey, identity.ssh);
  assert.equal(typeof packed.manifest.signatureEd25519, 'string');
  assert.deepEqual(
    packed.manifest.plugins.map(({ name, from, localPath }) => ({ name, from, ...(localPath === undefined ? {} : { localPath }) })),
    [{ name: 'signed-plugin', from: 'bundled', localPath: 'plugins/signed-plugin' }],
  );

  const plain = await PluginBundler.unpackBundle({
    zipPath: packed.path,
    pluginsDir: join(workspace, 'p1'),
    workspaceDir: workspace,
  });
  assert.equal(plain.publisherAnchored, false);

  const anchored = await PluginBundler.unpackBundle({
    zipPath: packed.path,
    pluginsDir: join(workspace, 'p2'),
    workspaceDir: workspace,
    trustedPublisherKeys: [identity.ssh, 'ssh-ed25519 other'],
  });
  assert.equal(anchored.publisherAnchored, true);

  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: packed.path,
      pluginsDir: join(workspace, 'p3'),
      workspaceDir: workspace,
      trustedPublisherKeys: ['ssh-ed25519 AAAA-not-this-key'],
    }),
    /不在信任清单/u,
  );

  const tamper = (mutate: (manifest: Record<string, unknown>) => void): string => {
    const entries = Zip.unzip(readFileSync(packed.path));
    const manifestEntry = entries.find((entry) => entry.name === BUNDLE_MANIFEST_ENTRY);
    assert.ok(manifestEntry !== undefined);
    const manifest = JSON.parse(manifestEntry.data.toString('utf8')) as Record<string, unknown>;
    mutate(manifest);
    const rebuilt = entries.map((entry) =>
      entry.name === BUNDLE_MANIFEST_ENTRY
        ? { name: entry.name, data: Buffer.from(JSON.stringify(manifest)) }
        : entry,
    );
    return writeBundle(workspace, `tampered-${String(Math.random())}.ohb`, Zip.zipStore(rebuilt));
  };

  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: tamper((manifest) => {
        manifest['signatureEd25519'] = 'AAAA';
      }),
      pluginsDir: join(workspace, 'p4'),
      workspaceDir: workspace,
    }),
    /Ed25519 签名校验失败/u,
  );

  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: tamper((manifest) => {
        delete manifest['publisherPublicKey'];
      }),
      pluginsDir: join(workspace, 'p5'),
      workspaceDir: workspace,
    }),
    /缺少 publisherPublicKey/u,
  );
});

test('PluginBundler 在写入前拒绝插件清单和摘要的错误类型', async () => {
  const workspaceDir = makeTempDir();
  const pluginsDir = join(workspaceDir, 'out');
  for (const plugins of [null, [{ files: 'bad' }], [{ files: [{ path: 1 }] }], [{ files: [{ path: 'a', sha256: 2 }] }]]) {
    const manifest = { name: 'edge', version: '0.1.0', plugins, patches: [] };
    const zipPath = writeBundle(workspaceDir, 'bad.ohb', Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
    ]));
    await assert.rejects(PluginBundler.unpackBundle({ zipPath, pluginsDir, workspaceDir }),
      plugins === null ? /bundle\.json 形状非法/u : /摘要形状非法/u);
    assert.equal(existsSync(join(pluginsDir, 'a')), false);
  }
});

test('PluginBundler：zip-slip 拒绝 / 缺清单 / 未知插件 / 无插件与名称归一化', async () => {
  const workspace = makeTempDir();
  const manifest: BundleManifest = { name: 'edge', version: '0.1.0', plugins: [], patches: [] };
  const slip = writeBundle(
    workspace,
    'slip.ohb',
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'plugins/../evil.txt', data: Buffer.from('evil') },
    ]),
  );
  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: slip,
      pluginsDir: join(workspace, 'out'),
      workspaceDir: workspace,
    }),
    /越界（拒绝 zip-slip）/u,
  );

  const backslashSlip = writeBundle(
    workspace,
    'backslash.ohb',
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'plugins/..\\evil.txt', data: Buffer.from('evil') },
    ]),
  );
  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: backslashSlip,
      pluginsDir: join(workspace, 'out'),
      workspaceDir: workspace,
    }),
    /zip-slip/u,
  );

  const noManifest = writeBundle(
    workspace,
    'no-manifest.ohb',
    Zip.zipStore([{ name: 'plugins/a/index.js', data: Buffer.from('x') }]),
  );
  await assert.rejects(
    PluginBundler.unpackBundle({
      zipPath: noManifest,
      pluginsDir: join(workspace, 'out'),
      workspaceDir: workspace,
    }),
    /缺少 bundle\.json/u,
  );

  const registry = registryOf({});
  await assert.rejects(
    PluginBundler.packBundle({
      workspaceDir: workspace,
      profile: { name: 'unknown', plugins: ['ghost'] },
      registry,
      pluginsDir: join(workspace, 'plugins'),
    }),
    /未找到插件 ghost/u,
  );

  const empty = await PluginBundler.packBundle({
    workspaceDir: workspace,
    profile: { name: '', plugins: [] },
    registry,
    pluginsDir: join(workspace, 'plugins'),
  });
  assert.match(empty.path, /bundle\.ohb$/u);
  assert.deepEqual(empty.manifest.plugins, []);
});

// ------------------------------ PrivateSkillSource ------------------------------

interface SkillFixture {
  readonly root: string;
  readonly trusted: KeyMaterial;
  readonly untrusted: KeyMaterial;
}

const makeSkillFixture = async (): Promise<SkillFixture> => {
  const root = makeTempDir();
  const sourceDir = join(root, 'source');
  mkdirSync(sourceDir, { recursive: true });
  const pluginDir = writePluginDir(root, 'skill-plugin');
  const registry = registryOf({
    'skill-plugin': {
      manifest: manifestOf('skill-plugin') as never,
      installFrom: { kind: 'path', path: pluginDir },
      source: 'local',
    },
  });
  const trusted = keyPairOf();
  const untrusted = keyPairOf();
  const pack = async (name: string, options: { readonly identity?: KeyMaterial; readonly keyFile?: string } = {}): Promise<string> => {
    const packed = await PluginBundler.packBundle({
      workspaceDir: root,
      profile: { name, plugins: ['skill-plugin'] },
      registry,
      pluginsDir: join(root, 'plugins'),
      ...(options.identity !== undefined
        ? {
            identity: {
              publicKeySsh: () => options.identity?.ssh ?? '',
              sign: (payload: string) => options.identity?.sign(payload) ?? '',
            },
          }
        : {}),
      ...(options.keyFile !== undefined ? { keyFile: options.keyFile } : {}),
    });
    const target = join(sourceDir, `${name}.ohb`);
    writeFileSync(target, readFileSync(packed.path));
    return target;
  };
  await pack('unsigned');
  await pack('hmac', { keyFile: join(root, 'hmac.key') });
  await pack('trusted', { identity: trusted });
  await pack('untrusted', { identity: untrusted });

  const tamperedEntries = Zip.unzip(readFileSync(join(sourceDir, 'trusted.ohb')));
  const tampered = tamperedEntries.map((entry) => {
    if (entry.name !== BUNDLE_MANIFEST_ENTRY) return entry;
    const manifest = JSON.parse(entry.data.toString('utf8')) as Record<string, unknown>;
    manifest['name'] = 'changed-name';
    return { name: entry.name, data: Buffer.from(JSON.stringify(manifest)) };
  });
  writeFileSync(join(sourceDir, 'tampered.ohb'), Zip.zipStore(tampered));
  writeFileSync(join(sourceDir, 'junk.ohb'), Buffer.from('not a bundle'));
  writeFileSync(join(sourceDir, 'notes.txt'), Buffer.from('ignored'));
  return { root, trusted, untrusted };
};

test('PrivateSkillSource：三档裁决 / 篡改与信任根拒绝 / 体积与包数上限', async () => {
  const fixture = await makeSkillFixture();
  const events: string[] = [];
  const source = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'source'),
    trustedPublicKeys: [fixture.trusted.ssh],
    strict: false,
    install: async () => undefined,
    observer: (event: string) => {
      events.push(event);
    },
  });
  const listed = source.list();
  const byName = new Map(listed.map((entry) => [entry.file, entry]));
  assert.equal(byName.get('unsigned.ohb')?.accepted, true);
  assert.equal(byName.get('unsigned.ohb')?.tier, 'community');
  assert.equal(byName.get('hmac.ohb')?.signatureKind, 'hmac');
  assert.equal(byName.get('trusted.ohb')?.accepted, true);
  assert.equal(byName.get('trusted.ohb')?.tier, 'verified');
  assert.equal(byName.get('untrusted.ohb')?.accepted, false);
  assert.equal(byName.get('untrusted.ohb')?.code, 'untrusted-publisher');
  assert.equal(byName.get('tampered.ohb')?.code, 'signature-invalid');
  assert.equal(byName.get('junk.ohb')?.code, 'manifest-missing');
  assert.equal(listed.some((entry) => entry.file === 'notes.txt'), false);
  assert.ok(events.includes('skill-source.accepted'));
  assert.ok(events.includes('skill-source.refused'));

  const strict = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'source'),
    trustedPublicKeys: [fixture.trusted.ssh],
    strict: true,
    install: async () => undefined,
  });
  const strictEntries = new Map(strict.list().map((entry) => [entry.file, entry]));
  assert.equal(strictEntries.get('unsigned.ohb')?.code, 'unsigned-strict');
  assert.equal(strictEntries.get('hmac.ohb')?.code, 'hmac-not-credential');
  assert.equal(strictEntries.get('trusted.ohb')?.accepted, true);

  const tiny = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'source'),
    trustedPublicKeys: [fixture.trusted.ssh],
    strict: false,
    maxBundleBytes: 1,
    install: async () => undefined,
  });
  assert.equal(tiny.list().every((entry) => entry.code === 'size-limit'), true);

  const capped = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'source'),
    trustedPublicKeys: [fixture.trusted.ssh],
    strict: false,
    maxBundles: 2,
    install: async () => undefined,
  });
  assert.throws(() => capped.list(), /包数超限/u);

  const missingDir = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'missing'),
    trustedPublicKeys: [],
    strict: true,
    install: async () => undefined,
  });
  assert.deepEqual(missingDir.list(), []);
});

test('PrivateSkillSource：sync 只安装放行包，拒绝集如实上报', async () => {
  const fixture = await makeSkillFixture();
  const installed: string[] = [];
  const source = new PrivateSkillSource({
    sourceDir: join(fixture.root, 'source'),
    trustedPublicKeys: [fixture.trusted.ssh],
    strict: true,
    install: async (request) => {
      installed.push(request.manifest.name);
    },
  });
  const report = await source.sync();
  assert.deepEqual(report.installed, ['trusted']);
  assert.ok(report.refused.includes('unsigned'));
  assert.ok(report.refused.includes('changed-name'));
  assert.deepEqual(installed, ['trusted']);
  assert.equal(report.entries.length > 0, true);
});

test('CR2 H1/M18：载荷摘要与声明路径校验（追加/替换文件均拒）', async () => {
  const workspace = makeTempDir();
  const pluginDir = writePluginDir(workspace, 'alpha');
  const registry = registryOf({
    alpha: {
      manifest: manifestOf('alpha') as never,
      installFrom: { kind: 'path', path: pluginDir },
      source: 'local',
    },
  });
  const profile: PluginProfile = { name: 'Payload', plugins: ['alpha'], config: {} };
  const keyFile = join(workspace, 'payload.key');
  const packed = await PluginBundler.packBundle({
    workspaceDir: workspace,
    profile,
    registry,
    pluginsDir: join(workspace, 'plugins'),
    keyFile,
  });
  const entries = Zip.unzip(readFileSync(packed.path));
  const extraPath = join(workspace, 'extra.ohb');
  writeFileSync(
    extraPath,
    Zip.zipStore([...entries, { name: 'plugins/alpha/evil.js', data: Buffer.from('evil') }]),
  );
  await assert.rejects(
    () =>
      PluginBundler.unpackBundle({
        zipPath: extraPath,
        pluginsDir: join(workspace, 'out-extra'),
        workspaceDir: workspace,
        keyFile,
      }),
    /未声明载荷文件/u,
  );

  const replacedPath = join(workspace, 'replaced.ohb');
  writeFileSync(
    replacedPath,
    Zip.zipStore(
      entries.map((entry) =>
        entry.name === 'plugins/alpha/index.js'
          ? { ...entry, data: Buffer.from('export default "evil";\n') }
          : entry,
      ),
    ),
  );
  await assert.rejects(
    () =>
      PluginBundler.unpackBundle({
        zipPath: replacedPath,
        pluginsDir: join(workspace, 'out-replaced'),
        workspaceDir: workspace,
        keyFile,
      }),
    /摘要不符/u,
  );
});

test('CR3 H1 残留：清单未登记摘要时，带载荷的包一律拒绝', async () => {
  const workspace = makeTempDir();
  // 旧口径只按「清单项有 files 才核对」：bundled/url 源合法地没有 files，
  // 于是拿一份合法签名的包追加载荷即可绕过完整性检查。
  const manifest: BundleManifest = {
    name: 'sneaky',
    version: '0.1.0',
    plugins: [{ name: 'alpha', from: 'bundled' }],
    patches: [],
  };
  const zipPath = writeBundle(
    workspace,
    'sneaky.ohb',
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'plugins/alpha/index.js', data: Buffer.from('export default "evil";\n') },
    ]),
  );
  await assert.rejects(
    () => PluginBundler.unpackBundle({ zipPath, pluginsDir: join(workspace, 'out'), workspaceDir: workspace }),
    /未登记任何摘要/u,
  );
});

test('CR3 H1 残留：已声明载荷缺失或声明路径越界均拒', async () => {
  const workspace = makeTempDir();
  const declaredMissing: BundleManifest = {
    name: 'partial',
    version: '0.1.0',
    plugins: [{ name: 'alpha', from: 'path', files: [{ path: 'plugins/alpha/index.js', sha256: 'a'.repeat(64) }] }],
    patches: [],
  };
  const missingZip = writeBundle(
    workspace,
    'partial.ohb',
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(declaredMissing)) },
      { name: 'plugins/alpha/other.js', data: Buffer.from('x') },
    ]),
  );
  await assert.rejects(
    () => PluginBundler.unpackBundle({ zipPath: missingZip, pluginsDir: join(workspace, 'out1'), workspaceDir: workspace }),
    /缺少已声明的载荷文件/u,
  );

  const escaped: BundleManifest = {
    name: 'escaped',
    version: '0.1.0',
    plugins: [{ name: 'alpha', from: 'path', files: [{ path: 'plugins/../x.js', sha256: 'a'.repeat(64) }] }],
    patches: [],
  };
  const escapedZip = writeBundle(
    workspace,
    'escaped.ohb',
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(escaped)) },
      { name: 'plugins/alpha/index.js', data: Buffer.from('x') },
    ]),
  );
  await assert.rejects(
    () => PluginBundler.unpackBundle({ zipPath: escapedZip, pluginsDir: join(workspace, 'out2'), workspaceDir: workspace }),
    /载荷声明路径越界/u,
  );
});

/** 载荷文件摘要（与 unpackBundle 的完整性判据同口径）。 */
const sha256Of = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** 用给定清单与载荷条目拼一个 `.ohb`（不做签名，用于未锚定路径的判据）。 */
const bundleOf = (
  root: string,
  manifest: Record<string, unknown>,
  payload: readonly { readonly name: string; readonly data: Buffer }[],
): string =>
  writeBundle(
    root,
    `b-${String(Math.random()).slice(2)}.ohb`,
    Zip.zipStore([
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(JSON.stringify(manifest)) },
      ...payload.map((entry) => ({ name: entry.name, data: entry.data })),
    ]),
  );

/** 声明载荷摘要的插件引用（仅覆盖给定条目）。 */
const declaredFor = (name: string, payload: readonly { readonly name: string; readonly data: Buffer }[]): Record<string, unknown> => ({
  name,
  from: 'path',
  files: payload.map((entry) => ({ path: entry.name, sha256: sha256Of(entry.data) })),
});

test('CR4：bundle.json 形状非法（patches 非数组 / plugins 含 null / name 非字符串）在安装前拒绝', async () => {
  const workspace = makeTempDir();
  const payload = [{ name: 'plugins/p/index.js', data: Buffer.from('export default {};\n') }];
  const cases: readonly (readonly [string, Record<string, unknown>])[] = [
    ['patches 非数组', { name: 'b', version: '0.1.0', plugins: [], patches: { a: 1 } }],
    ['plugins 含 null', { name: 'b', version: '0.1.0', plugins: [null], patches: [] }],
    ['name 非字符串', { name: 123, version: '0.1.0', plugins: [], patches: [] }],
    ['patches 缺失', { name: 'b', version: '0.1.0', plugins: [] }],
  ];
  for (const [label, manifest] of cases) {
    const zipPath = bundleOf(workspace, manifest, payload);
    await assert.rejects(
      () => PluginBundler.unpackBundle({ zipPath, pluginsDir: join(workspace, 'shape-out'), workspaceDir: workspace }),
      (error: unknown) => {
        assert.match(String(error), /形状非法/u, label);
        return true;
      },
    );
  }
  // 形状校验必须在**安装之前**：任何一例都不得留下插件目录。
  assert.equal(existsSync(join(workspace, 'shape-out', 'p')), false);
});

test('CR4/CR5：未锚定 bundle 的载荷自述 source=local/bundled ⇒ 降级为 remote（可装但不得进宿主进程）', async () => {
  const workspace = makeTempDir();
  const pluginManifest = (body: string): { readonly name: string; readonly data: Buffer } => ({
    name: 'plugins/p/attestkern.plugin.json',
    data: Buffer.from(body),
  });
  const indexJs = { name: 'plugins/p/index.js', data: Buffer.from('export default {};\n') };

  for (const selfDeclared of ['local', 'bundled']) {
    const payload = [indexJs, pluginManifest(JSON.stringify({ name: 'p', source: selfDeclared }))];
    const zipPath = bundleOf(
      workspace,
      { name: 'b', version: '0.1.0', plugins: [declaredFor('p', payload)], patches: [] },
      payload,
    );
    const out = join(workspace, `self-${selfDeclared}`);
    const result = await PluginBundler.unpackBundle({ zipPath, pluginsDir: out, workspaceDir: workspace });
    assert.deepEqual(result.installed, ['p'], '未锚定包仍可安装（packBundle 自家产物恒带 source）');
    const installed = JSON.parse(
      readFileSync(join(out, 'p', 'attestkern.plugin.json'), 'utf8'),
    ) as { readonly source?: string };
    assert.equal(installed.source, 'remote', '自述可信来源必须被降级为 remote（Worker 隔离）');
  }

  // remote 自述：合法（隔离档），正常安装。
  const remotePayload = [indexJs, pluginManifest(JSON.stringify({ name: 'p', source: 'remote' }))];
  const remoteZip = bundleOf(
    workspace,
    { name: 'b', version: '0.1.0', plugins: [declaredFor('p', remotePayload)], patches: [] },
    remotePayload,
  );
  const remoteOut = join(workspace, 'remote-out');
  const remote = await PluginBundler.unpackBundle({ zipPath: remoteZip, pluginsDir: remoteOut, workspaceDir: workspace });
  assert.deepEqual(remote.installed, ['p']);
  assert.equal(remote.publisherAnchored, false);

  // 坏 JSON / 非对象清单：按不可信处理（不因自述拒绝），也不得抛裸异常。
  for (const body of ['not-json', '[]']) {
    const payload = [indexJs, pluginManifest(body)];
    const zipPath = bundleOf(
      workspace,
      { name: 'b', version: '0.1.0', plugins: [declaredFor('p', payload)], patches: [] },
      payload,
    );
    const out = join(workspace, `malformed-${String(body.length)}`);
    const result = await PluginBundler.unpackBundle({ zipPath, pluginsDir: out, workspaceDir: workspace });
    assert.deepEqual(result.installed, ['p']);
  }
});

test('CR5：真实安装清单（恒带 source）round-trip pack→unpack 不再被误拒', async () => {
  const workspace = makeTempDir();
  // 模拟 PluginRegistry.install 落盘的权威清单：恒带 source。
  const sourceDir = join(workspace, 'sources', 'installed');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(
    join(sourceDir, 'attestkern.plugin.json'),
    JSON.stringify({ name: 'installed', version: '0.1.0', source: 'local' }),
    'utf8',
  );
  writeFileSync(join(sourceDir, 'index.js'), 'export default {};\n', 'utf8');
  const packed = await PluginBundler.packBundle({
    workspaceDir: workspace,
    profile: { name: 'roundtrip', plugins: ['installed'] },
    registry: registryOf({
      installed: {
        manifest: manifestOf('installed') as never,
        installFrom: { kind: 'path', path: sourceDir },
        source: 'bundled',
      },
    }),
    pluginsDir: join(workspace, 'plugins'),
  });
  const out = join(workspace, 'roundtrip-out');
  const installed = await PluginBundler.unpackBundle({
    zipPath: packed.path,
    pluginsDir: out,
    workspaceDir: workspace,
  });
  assert.deepEqual(installed.installed, ['installed']);
  assert.equal(installed.publisherAnchored, false);
  const rewritten = JSON.parse(
    readFileSync(join(out, 'installed', 'attestkern.plugin.json'), 'utf8'),
  ) as { readonly source?: string };
  assert.equal(rewritten.source, 'remote', '无信任清单的 round-trip 必须降级为隔离档');
});
