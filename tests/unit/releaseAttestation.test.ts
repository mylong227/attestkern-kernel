/**
 * `ReleaseAttestationBuilder` 的判据：SBOM 与 tarball 的 digest 必须可离线复核，
 * 任何产物被替换都必须变红——第三方无需信任生成方，只需重算 SHA-256 即可证伪。
 */
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign as signSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface BuilderLike {
  generate(root: string, outDir: string, deps?: {
    run?: (args: readonly string[]) => string;
    now?: () => string;
    sign?: (bytes: Buffer) => Buffer;
    publicKey?: string;
  }): {
    version: string;
    generatedAt: string;
    sbom: { format: string; file: string; sha256: string };
    tarball: { file: string; sha256: string; size: number; fileCount: number };
    toolchain: { node: string; npm: string };
    signature?: { alg: 'EdDSA'; publicKey: string; value: string };
  };
  verify(root: string, outDir: string, trustedPublicKey?: string): { ok: boolean; problems: readonly string[] };
  main(argv: readonly string[]): Promise<number>;
}

const loadBuilder = async (): Promise<BuilderLike> => {
  const module = await GateScriptLoader.load<{ ReleaseAttestationBuilder: BuilderLike }>(
    REPO,
    'scripts/releaseAttestation.ts',
  );
  return module.ReleaseAttestationBuilder;
};

/** 夹具：注入的 npm 输出（合法 SPDX + 一个 tarball），并写出对应产物文件。 */
const setup = (root: string, version = '0.1.0-alpha.65'): { deps: { run: (args: readonly string[]) => string; now: () => string }; outDir: string } => {
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: '@attestkern/kernel', version }), 'utf8');
  const outDir = join(root, 'attest');
  const sbom = JSON.stringify({ spdxVersion: 'SPDX-2.3', name: `@attestkern/kernel@${version}` });
  const tgz = Buffer.from(`tarball-bytes-for-${version}`);
  const deps = {
    run: (args: readonly string[]): string => {
      if (args[0] === 'sbom') return sbom;
      if (args[0] === 'pack') {
        // pack 会写 tarball 到 --pack-destination；这里在桩里同步写出，模拟真实行为。
        const dest = args[args.indexOf('--pack-destination') + 1] ?? outDir;
        const filename = `attestkern-kernel-${version}.tgz`;
        writeFileSync(join(dest, filename), tgz);
        return JSON.stringify([{ filename, size: tgz.length, files: [{ path: 'a' }, { path: 'b' }] }]);
      }
      if (args[0] === '--version') return '10.9.9\n';
      throw new Error(`unexpected npm args: ${args.join(' ')}`);
    },
    now: () => '2026-12-15T00:00:00Z',
  };
  return { deps, outDir };
};

test('ReleaseAttestation：生成清单后离线复核通过（含版本、SBOM、tarball 三方一致）', async () => {
  const builder = await loadBuilder();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-release-attest-'));
  try {
    const { deps, outDir } = setup(root);
    const attestation = builder.generate(root, outDir, deps);
    assert.equal(attestation.version, '0.1.0-alpha.65');
    assert.equal(attestation.generatedAt, '2026-12-15T00:00:00Z');
    assert.equal(attestation.sbom.format, 'spdx');
    assert.equal(attestation.tarball.fileCount, 2);
    assert.match(attestation.sbom.sha256, /^[a-f0-9]{64}$/u);
    assert.match(attestation.tarball.sha256, /^[a-f0-9]{64}$/u);
    // 清单本身要落盘——第三方拿到的正是这个文件。
    assert.ok(readFileSync(join(outDir, 'release-attestation.json'), 'utf8').includes(attestation.tarball.sha256));
    assert.deepEqual(builder.verify(root, outDir), { ok: true, problems: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReleaseAttestation：tarball 被替换 / SBOM 被篡改 / 版本漂移均复核变红', async () => {
  const builder = await loadBuilder();
  const scenarios = ['tarball', 'sbom', 'version'] as const;
  for (const scenario of scenarios) {
    const root = mkdtempSync(join(tmpdir(), `attestkern-release-attest-${scenario}-`));
    try {
      const { deps, outDir } = setup(root);
      const attestation = builder.generate(root, outDir, deps);
      if (scenario === 'tarball') {
        writeFileSync(join(outDir, attestation.tarball.file), 'tampered-tarball');
      } else if (scenario === 'sbom') {
        writeFileSync(join(outDir, attestation.sbom.file), '{"spdxVersion":"SPDX-2.3","name":"tampered"}');
      } else {
        writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.1.0-alpha.66' }));
      }
      const verdict = builder.verify(root, outDir);
      assert.equal(verdict.ok, false, `${scenario} 应复核变红`);
      const needle = scenario === 'version' ? '不一致' : scenario === 'sbom' ? 'SBOM digest 不符' : 'tarball digest 不符';
      assert.ok(verdict.problems.some((p) => p.includes(needle)), `${scenario}: ${verdict.problems.join(' / ')}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('ReleaseAttestation：非法 SBOM 输出 fail-closed 生成失败', async () => {
  const builder = await loadBuilder();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-release-attest-bad-'));
  try {
    const { deps, outDir } = setup(root);
    const bad = {
      ...deps,
      run: (args: readonly string[]): string => {
        if (args[0] === 'sbom') return '{"broken":true}';
        return deps.run(args);
      },
    };
    assert.throws(() => builder.generate(root, outDir, bad), /spdxVersion/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReleaseAttestation：Ed25519 签名可验证，篡改清单或换可信公钥均失败', async () => {
  const builder = await loadBuilder();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-release-attest-sign-'));
  try {
    const { deps, outDir } = setup(root);
    const pair = generateKeyPairSync('ed25519');
    const publicKey = createPublicKey(pair.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    const attestation = builder.generate(root, outDir, {
      ...deps,
      publicKey,
      sign: (bytes) => signSync(null, bytes, pair.privateKey),
    });
    assert.equal(attestation.signature?.alg, 'EdDSA');
    assert.deepEqual(builder.verify(root, outDir, publicKey), { ok: true, problems: [] });
    const manifestPath = join(outDir, 'release-attestation.json');
    const validManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    const reordered = Object.fromEntries(Object.entries(validManifest).reverse());
    writeFileSync(manifestPath, JSON.stringify(reordered), 'utf8');
    assert.equal(builder.verify(root, outDir, publicKey).ok, true, '签名输入必须 JCS 规范化，不能依赖 JSON 属性顺序');
    const badSize = {
      ...validManifest,
      tarball: { ...(validManifest['tarball'] as Record<string, unknown>), size: 1 },
    };
    writeFileSync(manifestPath, JSON.stringify(badSize), 'utf8');
    const sizeVerdict = builder.verify(root, outDir, publicKey);
    assert.equal(sizeVerdict.ok, false);
    assert.ok(sizeVerdict.problems.some((problem) => problem.includes('tarball 大小不符')));
    writeFileSync(manifestPath, JSON.stringify({ ...validManifest, generatedAt: 'not-a-date' }), 'utf8');
    assert.ok(builder.verify(root, outDir, publicKey).problems.some((problem) => problem.includes('generatedAt')));
    const escaped = {
      ...validManifest,
      tarball: { ...(validManifest['tarball'] as Record<string, unknown>), file: '../outside.tgz' },
    };
    writeFileSync(manifestPath, JSON.stringify(escaped), 'utf8');
    const escapedVerdict = builder.verify(root, outDir, publicKey);
    assert.equal(escapedVerdict.ok, false);
    assert.ok(escapedVerdict.problems.some((problem) => problem.includes('形状非法')));
    writeFileSync(manifestPath, JSON.stringify(validManifest), 'utf8');
    const other = generateKeyPairSync('ed25519');
    const otherPublicKey = createPublicKey(other.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    assert.equal(builder.verify(root, outDir, otherPublicKey).ok, false);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { generatedAt: string };
    manifest.generatedAt = '2026-12-16T00:00:00Z';
    writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    assert.equal(builder.verify(root, outDir, publicKey).ok, false);
    writeFileSync(manifestPath, 'null', 'utf8');
    assert.equal(builder.verify(root, outDir, publicKey).ok, false);
    writeFileSync(manifestPath, JSON.stringify({ ...attestation, signature: null }), 'utf8');
    const malformedSignature = builder.verify(root, outDir, publicKey);
    assert.equal(malformedSignature.ok, false);
    assert.ok(malformedSignature.problems.some((problem) => problem.includes('形状非法')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReleaseAttestation：非 Ed25519 密钥不得被标成 EdDSA 签名', async () => {
  const builder = await loadBuilder();
  const root = mkdtempSync(join(tmpdir(), 'attestkern-release-attest-alg-'));
  try {
    const { deps, outDir } = setup(root);
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicKey = createPublicKey(pair.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    assert.throws(() => builder.generate(root, outDir, {
      ...deps,
      publicKey,
      sign: (bytes) => signSync(null, bytes, pair.privateKey),
    }), /Ed25519/u);

    const good = generateKeyPairSync('ed25519');
    const goodPublicKey = createPublicKey(good.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    assert.throws(() => builder.generate(root, outDir, {
      ...deps,
      publicKey: goodPublicKey,
      sign: () => Buffer.alloc(64),
    }), /生成签名无法由声明公钥验证/u);

    const ed = generateKeyPairSync('ed25519');
    const edPublicKey = createPublicKey(ed.privateKey).export({ type: 'spki', format: 'pem' }).toString();
    builder.generate(root, outDir, {
      ...deps,
      publicKey: edPublicKey,
      sign: (bytes) => signSync(null, bytes, ed.privateKey),
    });
    const manifestPath = join(outDir, 'release-attestation.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      signature: { alg: 'EdDSA'; publicKey: string; value: string };
    };
    manifest.signature.publicKey = publicKey;
    writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
    const verdict = builder.verify(root, outDir, publicKey);
    assert.equal(verdict.ok, false);
    assert.ok(verdict.problems.some((problem) => problem.includes('Ed25519')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ReleaseAttestation：生成阶段拒绝路径逃逸、大小不一致和非法时间；CLI 缺参 fail-closed', async () => {
  const builder = await loadBuilder();
  const scenarios = ['filename', 'size', 'time'] as const;
  for (const scenario of scenarios) {
    const root = mkdtempSync(join(tmpdir(), `attestkern-release-attest-${scenario}-`));
    try {
      const { deps, outDir } = setup(root);
      if (scenario === 'filename') {
        const badRun = (args: readonly string[]): string => {
          if (args[0] === 'pack') {
            return JSON.stringify([{ filename: '../escape.tgz', size: 1, files: [] }]);
          }
          return deps.run(args);
        };
        assert.throws(() => builder.generate(root, outDir, { ...deps, run: badRun }), /tarball 文件名/u);
      } else if (scenario === 'size') {
        const badRun = (args: readonly string[]): string => {
          const output = deps.run(args);
          if (args[0] !== 'pack') return output;
          const entries = JSON.parse(output) as { size: number }[];
          entries[0]!.size += 1;
          return JSON.stringify(entries);
        };
        assert.throws(() => builder.generate(root, outDir, { ...deps, run: badRun }), /大小.*不一致/u);
      } else {
        assert.throws(
          () => builder.generate(root, outDir, { ...deps, now: () => 'not-a-date' }),
          /generatedAt 不是合法时间/u,
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  assert.equal(await builder.main(['--key']), 2);
  assert.equal(await builder.main(['--verify', '.tmp/release-attest', '--public-key']), 2);
  assert.equal(await builder.main(['--out']), 2);
});
