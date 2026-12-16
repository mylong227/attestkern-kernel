#!/usr/bin/env node
/** 发布产物可复核清单（CR 2026-12-15 §3.4）：生成 SPDX SBOM + tarball SHA-256 digest，
 * 并提供离线 `--verify` 复核——第三方无需信任生成方，只需清单与两个产物即可重算 digest。
 *
 * 用法：
 *   node scripts/releaseAttestation.ts                    # 生成 .tmp/release-attest/ 下的清单与产物
 *   node scripts/releaseAttestation.ts --out <dir>        # 指定输出目录
 *   node scripts/releaseAttestation.ts --verify <dir>     # 对某目录做离线复核（不调用 npm）
 */
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, sign as signCrypto, verify as verifyCrypto } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Jcs } from '../src/kernel/receipts/jcs.ts';
import { Shape } from '../src/kernel/util/shapeGuard/shape.ts';

/** 一份可离线复核的发布清单。 */
interface ReleaseAttestation {
  readonly version: string;
  readonly generatedAt: string;
  readonly sbom: { readonly format: 'spdx'; readonly file: string; readonly sha256: string };
  readonly tarball: { readonly file: string; readonly sha256: string; readonly size: number; readonly fileCount: number };
  readonly toolchain: { readonly node: string; readonly npm: string };
  readonly signature?: ReleaseSignature | undefined;
}

/** 可选 Ed25519 发布签名；publicKey 供离线复核，身份仍需调用方带外公钥钉住。 */
interface ReleaseSignature {
  readonly alg: 'EdDSA';
  readonly publicKey: string;
  readonly value: string;
}

/** 离线复核结论。 */
interface AttestationVerdict {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/** 可注入的执行器，便于测试注入假 npm 输出。 */
interface AttestationDeps {
  readonly run?: (args: readonly string[]) => string;
  readonly now?: () => string;
  readonly sign?: (bytes: Buffer) => Buffer;
  readonly publicKey?: string;
}

/** tarball 清单条目（`npm pack --json` 的形状子集）。 */
interface PackEntry {
  readonly filename?: unknown;
  readonly size?: unknown;
  readonly files?: unknown;
}

const MANIFEST_FILE = 'release-attestation.json';

export class ReleaseAttestationBuilder {
  private constructor() {}

  private static readonly HASH_PATTERN = /^[a-f0-9]{64}$/u;
  private static readonly SIGNATURE_SHAPE = Shape.objectOf({
    alg: Shape.literal('EdDSA'),
    publicKey: Shape.matching(/\S/u),
    value: Shape.matching(/^[A-Za-z0-9_-]{86}$/u),
  });
  /** 外部清单必须完整过形状守卫，畸形 JSON 不得在复核中触发裸 TypeError。 */
  private static readonly MANIFEST_SHAPE = Shape.objectOf({
    version: Shape.matching(/\S/u),
    generatedAt: Shape.matching(/\S/u),
    sbom: Shape.objectOf({
      format: Shape.literal('spdx'),
      file: Shape.matching(/\S/u),
      sha256: Shape.matching(ReleaseAttestationBuilder.HASH_PATTERN),
    }),
    tarball: Shape.objectOf({
      file: Shape.matching(/\S/u),
      sha256: Shape.matching(ReleaseAttestationBuilder.HASH_PATTERN),
      size: Shape.isNonNegativeInt,
      fileCount: Shape.isNonNegativeInt,
    }),
    toolchain: Shape.objectOf({
      node: Shape.matching(/\S/u),
      npm: Shape.matching(/\S/u),
    }),
    signature: Shape.optional(ReleaseAttestationBuilder.SIGNATURE_SHAPE),
  });

  /** 生成清单：调用 npm sbom / npm pack 产出两个文件并固化其 digest。 */
  static generate(root: string, outDir: string, deps: AttestationDeps = {}): ReleaseAttestation {
    const run = deps.run ?? ((args: readonly string[]) => ReleaseAttestationBuilder.runNpm(root, args));
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown; files?: unknown };
    const version = typeof pkg.version === 'string' ? pkg.version : '';
    if (version === '') throw new Error('[release-attest] package.json 缺少 version');
    const generatedAt = (deps.now ?? (() => new Date().toISOString()))();
    if (!Number.isFinite(Date.parse(generatedAt))) {
      throw new Error('[release-attest] generatedAt 不是合法时间');
    }
    if (Array.isArray(pkg.files) && pkg.files.includes('dist') && !existsSync(join(root, 'dist', 'index.js'))) {
      throw new Error('[release-attest] 包声明 dist 但缺少 dist/index.js：先执行 npm run build');
    }
    mkdirSync(outDir, { recursive: true });

    // SBOM：必须是合法 SPDX 2.x 文档，避免把错误页当成证据固化。
    const sbomRaw = run(['sbom', '--sbom-format', 'spdx']);
    let spdx: { spdxVersion?: unknown; name?: unknown };
    try {
      spdx = JSON.parse(sbomRaw) as { spdxVersion?: unknown; name?: unknown };
    } catch {
      throw new Error('[release-attest] npm sbom 输出不是 JSON');
    }
    if (typeof spdx.spdxVersion !== 'string' || !spdx.spdxVersion.startsWith('SPDX-')) {
      throw new Error('[release-attest] SBOM 缺少合法 spdxVersion');
    }
    if (typeof spdx.name !== 'string' || !spdx.name.includes(version)) {
      throw new Error(`[release-attest] SBOM name（${String(spdx.name)}）不含版本 ${version}`);
    }
    const sbomFile = `sbom-${version}.spdx.json`;
    const sbomBytes = Buffer.from(sbomRaw, 'utf8');
    writeFileSync(join(outDir, sbomFile), sbomBytes);

    // tarball：--ignore-scripts 跳过 prepack（dist 已由 verify 的 build 段产出），保证本地可重放。
    const packRaw = run(['pack', '--ignore-scripts', '--json', '--pack-destination', outDir]);
    let entries: PackEntry[];
    try {
      entries = JSON.parse(packRaw) as PackEntry[];
    } catch {
      throw new Error('[release-attest] npm pack 输出不是 JSON');
    }
    const entry = Array.isArray(entries) ? entries[0] : undefined;
    if (entry === undefined || typeof entry.filename !== 'string' || entry.filename === '') {
      throw new Error('[release-attest] npm pack 未返回 tarball 文件名');
    }
    if (basename(entry.filename) !== entry.filename || entry.filename === '.' || entry.filename === '..') {
      throw new Error(`[release-attest] npm pack 返回非法 tarball 文件名：${entry.filename}`);
    }
    const tgzBytes = readFileSync(join(outDir, entry.filename));
    if (typeof entry.size === 'number' && entry.size !== tgzBytes.length) {
      throw new Error(
        `[release-attest] npm pack 回报大小 ${String(entry.size)} 与实测 ${String(tgzBytes.length)} 不一致`,
      );
    }
    const unsigned: ReleaseAttestation = {
      version,
      generatedAt,
      sbom: { format: 'spdx', file: sbomFile, sha256: ReleaseAttestationBuilder.sha256(sbomBytes) },
      tarball: {
        file: entry.filename,
        sha256: ReleaseAttestationBuilder.sha256(tgzBytes),
        size: tgzBytes.length,
        fileCount: Array.isArray(entry.files) ? entry.files.length : 0,
      },
      toolchain: { node: process.version, npm: ReleaseAttestationBuilder.npmVersion(root, run) },
    };
    const signingRequested = deps.sign !== undefined || deps.publicKey !== undefined;
    if (signingRequested && (deps.sign === undefined || deps.publicKey === undefined ||
        !ReleaseAttestationBuilder.isEd25519PublicKey(deps.publicKey))) {
      throw new Error('[release-attest] 发布签名必须同时提供 Ed25519 签名器与 SPKI 公钥');
    }
    let attestation: ReleaseAttestation = unsigned;
    if (signingRequested) {
      const bytes = ReleaseAttestationBuilder.signatureBytes(unsigned);
      const signature = deps.sign!(bytes);
      const publicKey = createPublicKey(deps.publicKey!);
      if (!Buffer.isBuffer(signature) || signature.length !== 64 ||
          !verifyCrypto(null, bytes, publicKey, signature)) {
        throw new Error('[release-attest] 生成签名无法由声明公钥验证');
      }
      attestation = {
        ...unsigned,
        signature: {
          alg: 'EdDSA',
          publicKey: deps.publicKey!,
          value: signature.toString('base64url'),
        },
      };
    }
    writeFileSync(join(outDir, MANIFEST_FILE), `${JSON.stringify(attestation, null, 2)}\n`);
    return attestation;
  }

  /** 离线复核：只读清单指向的文件与 package.json，不调用 npm、不触网。 */
  static verify(root: string, outDir: string, trustedPublicKey?: string): AttestationVerdict {
    const problems: string[] = [];
    let manifest: ReleaseAttestation;
    let packageVersion: unknown;
    try {
      const raw: unknown = JSON.parse(readFileSync(join(outDir, MANIFEST_FILE), 'utf8'));
      if (!ReleaseAttestationBuilder.MANIFEST_SHAPE(raw)) {
        return { ok: false, problems: ['发布清单形状非法（版本、摘要、工具链或签名字段不完整）'] };
      }
      manifest = raw as ReleaseAttestation;
      const packageRaw: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      packageVersion = Shape.isObject(packageRaw) ? packageRaw['version'] : undefined;
    } catch (error) {
      return { ok: false, problems: [`清单不可读：${ReleaseAttestationBuilder.messageOf(error)}`] };
    }
    if (manifest.version !== packageVersion) {
      problems.push(`清单版本 ${String(manifest.version)} 与 package.json ${String(packageVersion)} 不一致`);
    }
    if (!Number.isFinite(Date.parse(manifest.generatedAt))) {
      problems.push('清单 generatedAt 不是合法时间');
    }
    ReleaseAttestationBuilder.checkDigest(outDir, manifest.sbom?.file, manifest.sbom?.sha256, 'SBOM', problems);
    ReleaseAttestationBuilder.checkDigest(outDir, manifest.tarball?.file, manifest.tarball?.sha256, 'tarball', problems);
    if (basename(manifest.tarball.file) === manifest.tarball.file &&
        manifest.tarball.file !== '.' && manifest.tarball.file !== '..') {
      try {
        const size = statSync(join(outDir, manifest.tarball.file)).size;
        if (size !== manifest.tarball.size) {
          problems.push(`tarball 大小不符：清单 ${String(manifest.tarball.size)} / 实测 ${String(size)}`);
        }
      } catch (error) {
        problems.push(`tarball 大小不可复核：${ReleaseAttestationBuilder.messageOf(error)}`);
      }
    }
    if (manifest.signature !== undefined) {
      ReleaseAttestationBuilder.verifySignature(manifest, trustedPublicKey, problems);
    } else if (trustedPublicKey !== undefined) {
      problems.push('清单未签名，无法使用可信公钥验证发布者身份');
    }
    return { ok: problems.length === 0, problems };
  }

  /** 签名输入：不含 signature 字段的确定性清单 JSON。 */
  private static signatureBytes(manifest: ReleaseAttestation): Buffer {
    const unsigned: ReleaseAttestation = {
      version: manifest.version,
      generatedAt: manifest.generatedAt,
      sbom: manifest.sbom,
      tarball: manifest.tarball,
      toolchain: manifest.toolchain,
    };
    return Buffer.from(Jcs.serialize(unsigned), 'utf8');
  }

  /** 验证 Ed25519 清单签名；带外公钥给定时还必须钉住同一 SPKI 公钥。 */
  private static verifySignature(
    manifest: ReleaseAttestation,
    trustedPublicKey: string | undefined,
    problems: string[],
  ): void {
    const signature = manifest.signature;
    if (signature === undefined || signature.alg !== 'EdDSA' ||
        typeof signature.publicKey !== 'string' || typeof signature.value !== 'string') {
      problems.push('发布签名形状非法');
      return;
    }
    if (trustedPublicKey !== undefined) {
      const embedded = ReleaseAttestationBuilder.publicKeyDigest(signature.publicKey);
      const trusted = ReleaseAttestationBuilder.publicKeyDigest(trustedPublicKey);
      if (embedded === null || trusted === null || embedded !== trusted) {
        problems.push('清单公钥与调用方带外钉住的公钥不一致');
        return;
      }
    }
    try {
      const key = createPublicKey(trustedPublicKey ?? signature.publicKey);
      if (key.asymmetricKeyType !== 'ed25519') {
        problems.push('发布签名必须使用 Ed25519（与 alg=EdDSA 一致）');
        return;
      }
      const valid = verifyCrypto(
        null,
        ReleaseAttestationBuilder.signatureBytes(manifest),
        key,
        Buffer.from(signature.value, 'base64url'),
      );
      if (!valid) problems.push('发布清单签名验证失败');
    } catch (error) {
      problems.push(`发布签名不可验证：${ReleaseAttestationBuilder.messageOf(error)}`);
    }
  }

  /** SPKI DER 的 SHA-256 指纹（忽略 PEM 换行差异）。 */
  private static publicKeyDigest(publicKey: string): string | null {
    try {
      const der = createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
      return createHash('sha256').update(der).digest('hex');
    } catch {
      return null;
    }
  }

  /** 发布签名公钥必须确为 Ed25519，防止任意密钥被标成 EdDSA。 */
  private static isEd25519PublicKey(publicKey: unknown): boolean {
    if (typeof publicKey !== 'string') return false;
    try {
      return createPublicKey(publicKey).asymmetricKeyType === 'ed25519';
    } catch {
      return false;
    }
  }

  /** 复核单个文件的 SHA-256；形状或内容不符都记问题，不抛异常（汇总全部失败项）。 */
  private static checkDigest(
    outDir: string,
    file: unknown,
    expected: unknown,
    label: string,
    problems: string[],
  ): void {
    if (typeof file !== 'string' || basename(file) !== file || file === '.' || file === '..' ||
        typeof expected !== 'string' || !ReleaseAttestationBuilder.HASH_PATTERN.test(expected)) {
      problems.push(`${label} 清单条目形状非法`);
      return;
    }
    try {
      const actual = ReleaseAttestationBuilder.sha256(readFileSync(join(outDir, file)));
      if (actual !== expected) problems.push(`${label} digest 不符：实测 ${actual} / 清单 ${expected}`);
    } catch (error) {
      problems.push(`${label} 产物不可读：${ReleaseAttestationBuilder.messageOf(error)}`);
    }
  }

  private static sha256(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
  }

  private static runNpm(root: string, args: readonly string[]): string {
    // Windows 上 npm 是 npm.cmd；spawnSync 不经 shell 时必须用带扩展名的真实文件名。
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(npmBin, [...args], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) {
      throw new Error(`[release-attest] npm ${args.join(' ')} 失败：${String(result.stderr ?? result.error?.message ?? '').slice(0, 300)}`);
    }
    return String(result.stdout ?? '');
  }

  private static npmVersion(root: string, run: (args: readonly string[]) => string): string {
    return run(['--version']).trim();
  }

  private static messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** 读取 `--flag <value>` 形式的可选参数。 */
  private static optionValue(argv: readonly string[], flag: string): string | undefined {
    const index = argv.indexOf(flag);
    const value = index < 0 ? undefined : argv[index + 1];
    return value !== undefined && !value.startsWith('--') ? value : undefined;
  }

  static async main(argv: readonly string[]): Promise<number> {
    const root = process.cwd();
    const verifyAt = argv.indexOf('--verify');
    if (verifyAt >= 0) {
      const candidate = argv[verifyAt + 1];
      const outDir = resolve(root, candidate !== undefined && !candidate.startsWith('--') ? candidate : join('.tmp', 'release-attest'));
      const keyPath = ReleaseAttestationBuilder.optionValue(argv, '--public-key');
      if (argv.includes('--public-key') && keyPath === undefined) {
        console.error('[release-attest] --public-key 缺少公钥路径');
        return 2;
      }
      let trustedPublicKey: string | undefined;
      try {
        trustedPublicKey = keyPath === undefined ? undefined : readFileSync(resolve(root, keyPath), 'utf8');
      } catch (error) {
        console.error(`[release-attest] 可信公钥不可读 —— ${ReleaseAttestationBuilder.messageOf(error)}`);
        return 2;
      }
      const verdict = ReleaseAttestationBuilder.verify(root, outDir, trustedPublicKey);
      if (!verdict.ok) {
        console.error('[release-attest] 复核失败：');
        for (const problem of verdict.problems) console.error(`  - ${problem}`);
        return 2;
      }
      console.log('[release-attest] OK —— SBOM 与 tarball digest 均可离线复核');
      return 0;
    }
    const outPath = ReleaseAttestationBuilder.optionValue(argv, '--out');
    if (argv.includes('--out') && outPath === undefined) {
      console.error('[release-attest] --out 缺少输出目录');
      return 2;
    }
    const outDir = resolve(root, outPath ?? join('.tmp', 'release-attest'));
    try {
      const keyPath = ReleaseAttestationBuilder.optionValue(argv, '--key');
      if (argv.includes('--key') && keyPath === undefined) {
        console.error('[release-attest] --key 缺少私钥路径');
        return 2;
      }
      let deps: AttestationDeps = {};
      if (keyPath !== undefined) {
        const privateKey = createPrivateKey(readFileSync(resolve(root, keyPath), 'utf8'));
        deps = {
          publicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString(),
          sign: (bytes: Buffer) => signCrypto(null, bytes, privateKey),
        };
      }
      const attestation = ReleaseAttestationBuilder.generate(root, outDir, deps);
      console.log(`[release-attest] 清单已生成：${join(outDir, MANIFEST_FILE)}`);
      console.log(`  SBOM     ${attestation.sbom.sha256}`);
      console.log(`  tarball  ${attestation.tarball.sha256}（${String(attestation.tarball.size)} 字节 / ${String(attestation.tarball.fileCount)} 文件）`);
      console.log(`  签名     ${attestation.signature === undefined ? '未签名（仅内容完整性）' : 'Ed25519 已签名'}`);
      return 0;
    } catch (error) {
      console.error(`[release-attest] 生成失败 —— ${ReleaseAttestationBuilder.messageOf(error)}`);
      return 1;
    }
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  process.exitCode = await ReleaseAttestationBuilder.main(process.argv.slice(2));
}
