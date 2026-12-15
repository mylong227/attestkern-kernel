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
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 一份可离线复核的发布清单。 */
interface ReleaseAttestation {
  readonly version: string;
  readonly generatedAt: string;
  readonly sbom: { readonly format: 'spdx'; readonly file: string; readonly sha256: string };
  readonly tarball: { readonly file: string; readonly sha256: string; readonly size: number; readonly fileCount: number };
  readonly toolchain: { readonly node: string; readonly npm: string };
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

  /** 生成清单：调用 npm sbom / npm pack 产出两个文件并固化其 digest。 */
  static generate(root: string, outDir: string, deps: AttestationDeps = {}): ReleaseAttestation {
    const run = deps.run ?? ((args: readonly string[]) => ReleaseAttestationBuilder.runNpm(root, args));
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
    const version = typeof pkg.version === 'string' ? pkg.version : '';
    if (version === '') throw new Error('[release-attest] package.json 缺少 version');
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
    const tgzBytes = readFileSync(join(outDir, entry.filename));
    const attestation: ReleaseAttestation = {
      version,
      generatedAt: (deps.now ?? (() => new Date().toISOString()))(),
      sbom: { format: 'spdx', file: sbomFile, sha256: ReleaseAttestationBuilder.sha256(sbomBytes) },
      tarball: {
        file: entry.filename,
        sha256: ReleaseAttestationBuilder.sha256(tgzBytes),
        size: typeof entry.size === 'number' ? entry.size : tgzBytes.length,
        fileCount: Array.isArray(entry.files) ? entry.files.length : 0,
      },
      toolchain: { node: process.version, npm: ReleaseAttestationBuilder.npmVersion(root, run) },
    };
    writeFileSync(join(outDir, MANIFEST_FILE), `${JSON.stringify(attestation, null, 2)}\n`);
    return attestation;
  }

  /** 离线复核：只读清单指向的文件与 package.json，不调用 npm、不触网。 */
  static verify(root: string, outDir: string): AttestationVerdict {
    const problems: string[] = [];
    let manifest: ReleaseAttestation;
    try {
      manifest = JSON.parse(readFileSync(join(outDir, MANIFEST_FILE), 'utf8')) as ReleaseAttestation;
    } catch (error) {
      return { ok: false, problems: [`清单不可读：${ReleaseAttestationBuilder.messageOf(error)}`] };
    }
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: unknown };
    if (manifest.version !== pkg.version) {
      problems.push(`清单版本 ${String(manifest.version)} 与 package.json ${String(pkg.version)} 不一致`);
    }
    ReleaseAttestationBuilder.checkDigest(outDir, manifest.sbom?.file, manifest.sbom?.sha256, 'SBOM', problems);
    ReleaseAttestationBuilder.checkDigest(outDir, manifest.tarball?.file, manifest.tarball?.sha256, 'tarball', problems);
    return { ok: problems.length === 0, problems };
  }

  /** 复核单个文件的 SHA-256；形状或内容不符都记问题，不抛异常（汇总全部失败项）。 */
  private static checkDigest(
    outDir: string,
    file: unknown,
    expected: unknown,
    label: string,
    problems: string[],
  ): void {
    if (typeof file !== 'string' || typeof expected !== 'string' || !/^[a-f0-9]{64}$/u.test(expected)) {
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

  static async main(argv: readonly string[]): Promise<number> {
    const root = process.cwd();
    const verifyAt = argv.indexOf('--verify');
    if (verifyAt >= 0) {
      const outDir = resolve(root, argv[verifyAt + 1] ?? join('.tmp', 'release-attest'));
      const verdict = ReleaseAttestationBuilder.verify(root, outDir);
      if (!verdict.ok) {
        console.error('[release-attest] 复核失败：');
        for (const problem of verdict.problems) console.error(`  - ${problem}`);
        return 2;
      }
      console.log('[release-attest] OK —— SBOM 与 tarball digest 均可离线复核');
      return 0;
    }
    const outAt = argv.indexOf('--out');
    const outDir = resolve(root, argv[outAt + 1] ?? join('.tmp', 'release-attest'));
    try {
      const attestation = ReleaseAttestationBuilder.generate(root, outDir);
      console.log(`[release-attest] 清单已生成：${join(outDir, MANIFEST_FILE)}`);
      console.log(`  SBOM     ${attestation.sbom.sha256}`);
      console.log(`  tarball  ${attestation.tarball.sha256}（${String(attestation.tarball.size)} 字节 / ${String(attestation.tarball.fileCount)} 文件）`);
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
