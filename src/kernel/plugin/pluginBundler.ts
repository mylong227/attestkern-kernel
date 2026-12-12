import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
chmodSync,
copyFileSync,
existsSync,
mkdirSync,
readdirSync,
readFileSync,
renameSync,
rmSync,
writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { ErrorMessage } from '../util/errorMessage.ts';
import { DigestEquals } from '../util/digestEquals.ts';
import { Ed25519PublicKey } from '../util/ed25519PublicKey.ts';
import { CanonicalManifest } from './canonicalManifest.ts';
import type { BundlePluginRef } from "./pluginBundler/bundlePluginRef.ts";
import { Zip, type ZipEntry } from './zip.ts';
export type { BundleManifest } from "./pluginBundler/bundleManifest.ts";
export type { BundlePatch } from "./pluginBundler/bundlePatch.ts";
export type { BundlePluginRef } from "./pluginBundler/bundlePluginRef.ts";
export type { PackBundleOptions } from "./pluginBundler/packBundleOptions.ts";
export type { PackBundleResult } from "./pluginBundler/packBundleResult.ts";
export type { UnpackBundleOptions } from "./pluginBundler/unpackBundleOptions.ts";
export type { UnpackBundleResult } from "./pluginBundler/unpackBundleResult.ts";

import type { BundlePatch } from "./pluginBundler/bundlePatch.ts";
import type { BundleManifest } from "./pluginBundler/bundleManifest.ts";
import type { PackBundleOptions } from "./pluginBundler/packBundleOptions.ts";
import type { PackBundleResult } from "./pluginBundler/packBundleResult.ts";
import type { UnpackBundleOptions } from "./pluginBundler/unpackBundleOptions.ts";
import type { UnpackBundleResult } from "./pluginBundler/unpackBundleResult.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 插件打包器：原模块级纯函数归拢为 `PluginBundler` 静态方法族，现改为实例方法以消除 `static`
 * （无隐式状态，同一实例可并发复用）。对外门面函数（`packBundle` / `unpackBundle`）签名不变，
 * 调用点（CLI bundle 子命令）零改动。
 */
export class PluginBundler {
  /**
   * 规范化的清单字符串（**排除全部签名字段**，供签名/校验）。
   *
   * 必须同时排除 `signatureEd25519` 与 `signature`：把签名纳入被签内容等于让签名覆盖自身
   * （写完就验不过）。而 `publisherPublicKey` **保留在**被签内容里——公钥不机密，
   * 纳入反而把"这把公钥"与"这份内容"绑定在一起。
   * @param manifest 清单
   * @returns 稳定键序的规范化 JSON
   */
  private canonicalManifest(manifest: BundleManifest): string {
    return PluginBundler.canonicalManifestOf(manifest);
  }

  /**
   * 规范化清单（**公开**：私有技能源 G2 要用同一个口径验签）。
   *
   * 为什么公开而不是让调用方自己 `JSON.stringify(rest, sortedKeys)`：口径复制一份 ⇒ 两处漂移
   * ⇒ 打包端签的与验签端算的不是同一串，症状是"自己签的包自己验不过"（极难查）。
   * @param manifest 清单
   * @returns 稳定键序的规范化 JSON（不含任何签名字段）
   */
  public static canonicalManifestOf(manifest: BundleManifest): string {
    return CanonicalManifest.of(manifest as unknown as Record<string, unknown>);
  }

  /** 用密钥对清单做 HMAC-SHA256。 */
  private signManifest(manifest: BundleManifest, key: Buffer): string {
    return createHmac('sha256', key).update(this.canonicalManifest(manifest)).digest('hex');
  }

  /** 读取或生成 HMAC 密钥（首次生成以 0600 落盘）。 */
  private resolveKey(keyFile: string): Buffer {
    if (existsSync(keyFile)) {
      return Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
    }
    const key = randomBytes(32);
    writeFileSync(keyFile, key.toString('hex'), { mode: 0o600 });
    try {
      chmodSync(keyFile, 0o600);
    } catch {
      /* 权限设置失败不致命 */
    }
    return key;
  }

  /** 递归收集目录内所有文件为 zip 条目（name 相对 base）。
   * @returns 无返回值。
   */
  private collectEntries(dir: string, base: string, out: ZipEntry[]): void {    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = base === '' ? entry.name : `${base}/${entry.name}`;
      if (entry.isDirectory()) {
        this.collectEntries(full, rel, out);
      } else {
        out.push({ name: rel, data: readFileSync(full) });
      }
    }
  }

  /** 递归复制目录（同 registry.copyDirRecursive 思路，避开 Windows \\?\ 坑）。
   * @returns 无返回值。
   */
  private copyDir(source: string, target: string): void {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const s = join(source, entry.name);
      const t = join(target, entry.name);
      if (entry.isDirectory()) {
        this.copyDir(s, t);
      } else {
        copyFileSync(s, t);
      }
    }
  }

  /**
   * 计算目录内全部文件的摘要（包内相对路径 + SHA-256），写进签名清单。
   * @param dir 目录绝对路径。
   * @param prefix 包内相对前缀（如 `plugins/foo`）。
   * @returns 文件摘要列表。
   */
  private digestsOf(dir: string, prefix: string): { readonly path: string; readonly sha256: string }[] {
    const out: { path: string; sha256: string }[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        out.push(...this.digestsOf(full, rel));
      } else {
        out.push({ path: rel, sha256: createHash('sha256').update(readFileSync(full)).digest('hex') });
      }
    }
    return out;
  }

  /**
   * 打包 profile 为自包含 `.ohb` 发布单元。
   * 收集每个插件的源目录（优先 installFrom.path；仅 url 远程源则回源时再取），
   * 写入 bundle.json + plugins/，整体压缩为 zip。提供 keyFile 时附 HMAC 签名。
   */
  public async packBundle(options: PackBundleOptions): Promise<PackBundleResult> {
    const staging = join(options.workspaceDir, '.attestkern', '.bundle-stage');
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    const pluginsStaging = join(staging, 'plugins');
    mkdirSync(pluginsStaging, { recursive: true });

    try {
      const refs: BundlePluginRef[] = [];
      for (const name of options.profile.plugins) {
        const descriptor = await options.registry.get(name);
        if (descriptor === undefined) {
          throw new AttestError(ErrorCode.NOT_FOUND, `打包失败：未找到插件 ${String(name)}`);
        }
        let localPath: string | undefined;
        let files: readonly { readonly path: string; readonly sha256: string }[] | undefined;
        if (descriptor.installFrom.kind === 'path') {
          const dest = join(pluginsStaging, name);
          this.copyDir(descriptor.installFrom.path, dest);
          localPath = `plugins/${name}`;
          files = this.digestsOf(dest, localPath);
        }
        refs.push({
          name,
          from: descriptor.source === 'bundled' ? 'bundled' : 'path',
          ...(localPath !== undefined ? { localPath } : {}),
          ...(files === undefined ? {} : { files }),
        });
      }

      const patches: BundlePatch[] = options.profile.config
        ? Object.entries(options.profile.config).map(([key, value]) => ({ key, value }))
        : [];

      const manifest: BundleManifest = {
        name: options.profile.name,
        version: '0.1.0',
        plugins: refs,
        patches,
      };

      if (options.keyFile !== undefined) {
        const key = this.resolveKey(options.keyFile);
        (manifest as { signature?: string }).signature = this.signManifest(manifest, key);
      }
      if (options.identity !== undefined) {
        // Ed25519（G2）：先写公钥再签——公钥在**被签内容**里，故必须在签名之前落定。
        (manifest as { publisherPublicKey?: string }).publisherPublicKey =
          options.identity.publicKeySsh();
        (manifest as { signatureEd25519?: string }).signatureEd25519 = options.identity.sign(
          this.canonicalManifest(manifest),
        );
      }

      writeFileSync(join(staging, 'bundle.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      const entries: ZipEntry[] = [];
      this.collectEntries(staging, '', entries);

      const outDir = options.outDir ?? join(options.workspaceDir, '.attestkern', 'bundles');
      mkdirSync(outDir, { recursive: true });
      const fileName = `${options.profile.name.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'bundle'}.ohb`;
      const outPath = join(outDir, fileName);
      writeFileSync(outPath, Zip.zipStore(entries));
      return { path: outPath, manifest };
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  /**
   * 解包 `.ohb`：还原插件到 pluginsDir，并写入补丁层供运行时合并。
   * 若 zipPath 附带签名且提供 keyFile，则校验（fail-closed，不匹配即抛错）。
   */
  public async unpackBundle(options: UnpackBundleOptions): Promise<UnpackBundleResult> {
    if (!existsSync(options.zipPath)) {
      throw new AttestError(ErrorCode.NOT_FOUND, `bundle 文件不存在: ${String(options.zipPath)}`);
    }
    const buffer = readFileSync(options.zipPath);
    const entries = Zip.unzip(buffer);
    const manifestEntry = entries.find((e) => e.name === 'bundle.json');
    if (manifestEntry === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle 缺少 bundle.json`);
    }
    let manifest: BundleManifest;
    try {
      manifest = JSON.parse(manifestEntry.data.toString('utf8')) as BundleManifest;
    } catch (error) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 不是合法 JSON：${String(ErrorMessage.of(error))}`);
    }

    if (manifest.signature !== undefined && options.keyFile !== undefined) {
      const key = this.resolveKey(options.keyFile);
      const expected = this.signManifest(manifest, key);
      // 2026-11-07 审计 P3：HMAC 比较用常量时间（与链式摘要共用 DigestEquals）。
      if (!DigestEquals.same(expected, manifest.signature)) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 签名校验失败（可能被篡改）`);
      }
    }
    // Ed25519 是**自包含**的（公钥在清单里）：一旦包声明了签名，任何解包路径都必须验，
    // 不能只在严格档的 PrivateSkillSource 里验——否则单独调 unpackBundle 就是绕过闸门。
    let publisherAnchored = false;
    if (manifest.signatureEd25519 !== undefined) {
      const publicKey = manifest.publisherPublicKey;
      if (typeof publicKey !== 'string' || publicKey === '') {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle 带 Ed25519 签名但缺少 publisherPublicKey`);
      }
      if (
        !Ed25519PublicKey.verify(
          PluginBundler.canonicalManifestOf(manifest),
          manifest.signatureEd25519,
          publicKey,
        )
      ) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle Ed25519 签名校验失败（可能被篡改）`);
      }
      // 来源锚定（P1-4）：给了信任清单就必须命中，否则整包拒（自签包不得冒充受信发布者）。
      const trusted = options.trustedPublisherKeys;
      if (trusted !== undefined) {
        publisherAnchored = trusted.some((key) => key.trim() === publicKey.trim());
        if (!publisherAnchored) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 发布者公钥不在信任清单内（来源未受信，拒绝解包）`);
        }
      }
    }

    // 还原插件目录（仅 plugins/ 前缀的条目）。
    // 2026-12-12 CR2 H1：签名只覆盖清单，必须按清单里的文件摘要逐条核对载荷；
    // CR2 M18：先写 staging，全部校验通过后再逐个原子换入（失败不留半装目录）。
    if (!Array.isArray(manifest.plugins)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 缺 plugins 数组（拒绝按未声明载荷安装）`);
    }
    const declared = new Map<string, string>();
    let requiresIntegrity = false;
    for (const ref of manifest.plugins) {
      if (ref.files === undefined) continue;
      const rawFiles: unknown = ref.files;
      if (!Array.isArray(rawFiles)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 的载荷摘要形状非法（需要 {path, sha256} 数组）`);
      }
      for (const file of rawFiles) {
        const record = file as { readonly path?: unknown; readonly sha256?: unknown };
        if (typeof record.path !== 'string' || typeof record.sha256 !== 'string') {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 的载荷摘要形状非法（需要 {path, sha256} 字符串）`);
        }
        declared.set(record.path, record.sha256);
      }
      requiresIntegrity = true;
    }
    const stagingRoot = join(options.pluginsDir, `.staging-${randomBytes(6).toString('hex')}`);
    const stagingResolved = resolve(stagingRoot);
    const installed: string[] = [];
    try {
      mkdirSync(stagingRoot, { recursive: true });
      for (const entry of entries) {
        if (!entry.name.startsWith('plugins/')) {
          continue;
        }
        const rest = entry.name.slice('plugins/'.length);
        if (rest === '') {
          continue;
        }
        // zip-slip：`plugins/../../x` 会写出 pluginsDir 之外。条目名来自外部 zip，
        // 必须按相对路径白名单校验（拒绝绝对路径、`..`、`.` 与反斜杠变体）。
        if (!PluginBundler.isSafeRelative(rest)) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 条目路径越界（拒绝 zip-slip）: ${String(entry.name)}`);
        }
        if (requiresIntegrity) {
          const expected = declared.get(entry.name);
          if (expected === undefined) {
            throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 含未声明载荷文件（拒绝安装）: ${String(entry.name)}`);
          }
          const actual = createHash('sha256').update(entry.data).digest('hex');
          if (!DigestEquals.same(actual, expected)) {
            throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 载荷摘要不符（文件被替换）: ${String(entry.name)}`);
          }
        }
        const dest = resolve(stagingResolved, rest);
        if (dest !== stagingResolved && !dest.startsWith(stagingResolved + sep)) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 条目路径越界（拒绝 zip-slip）: ${String(entry.name)}`);
        }
        const sepIndex = rest.indexOf('/');
        const pluginName = sepIndex === -1 ? rest : rest.slice(0, sepIndex);
        if (!installed.includes(pluginName)) {
          installed.push(pluginName);
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, entry.data);
      }
      for (const pluginName of installed) {
        const from = join(stagingRoot, pluginName);
        const to = join(options.pluginsDir, pluginName);
        rmSync(to, { recursive: true, force: true });
        renameSync(from, to);
      }
    } finally {
      rmSync(stagingRoot, { recursive: true, force: true });
    }

    // 写入补丁层（config 覆盖），供运行时合并
    const patchDir = join(options.workspaceDir, '.attestkern', 'bundle-patches');
    mkdirSync(patchDir, { recursive: true });
    const patchFile = join(patchDir, `${this.sanitizeId(manifest.name)}.json`);
    writeFileSync(
      patchFile,
      `${JSON.stringify({ name: manifest.name, patches: manifest.patches }, null, 2)}\n`,
      'utf8',
    );

    return { manifest, installed, patchFile, publisherAnchored };
  }

  /**
   * 相对路径白名单：拒绝绝对路径、`.`/`..` 段、空段与反斜杠。
   * @param rel 相对路径（zip 条目去掉 `plugins/` 前缀后的部分）
   * @returns 安全时为 true
   */
  private static isSafeRelative(rel: string): boolean {
    if (rel === '' || isAbsolute(rel) || rel.includes('\\')) return false;
    return !rel.split('/').some((part) => part === '' || part === '.' || part === '..');
  }

  /** 文件名归一化。 */
  private sanitizeId(name: string): string {
    const id = name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return id === '' ? 'unnamed' : id;
  }

  /** 打包 profile 为自包含 `.ohb` 发布单元（门面：委托默认打包器实例）。 */
  public static packBundle(options: PackBundleOptions): Promise<PackBundleResult> {
    return pluginBundler.packBundle(options);
  }

  /** 解包 `.ohb`（门面：委托默认打包器实例）。 */
  public static unpackBundle(options: UnpackBundleOptions): Promise<UnpackBundleResult> {
    return pluginBundler.unpackBundle(options);
  }
}

// ---- 门面兼容：保留原导出名，委托默认实例 ----
const pluginBundler = new PluginBundler();
