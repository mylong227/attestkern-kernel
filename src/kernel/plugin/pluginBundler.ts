import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
chmodSync,
copyFileSync,
existsSync,
mkdirSync,
readdirSync,
readFileSync,
rmSync,
writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { DigestEquals } from '../../foundation/digestEquals.ts';
import { Ed25519PublicKey } from '../../foundation/ed25519PublicKey.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { atomicFileWriter } from '../util/api/fileAccess.ts';
import { PluginReleaseStore } from './pluginReleaseStore.ts';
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
  public constructor(private readonly writer: Pick<typeof atomicFileWriter, 'renamePathSync'> = atomicFileWriter) {}

  /**
   * `bundle.json` 的声明式形状守卫（外部 JSON，**未受信**）。
   *
   * 2026-12-12 CR4：此前只 `JSON.parse` 后直接当 `BundleManifest` 用——`patches` 非数组会在
   * 安装**之后**被写进 config 补丁层，下一次配置加载在补丁层循环处抛裸 `TypeError`
   * （该文件持久存在 ⇒ 该工作区此后每次启动都失败）；`plugins:[null]` 与 `name:123`
   * 也分别以裸 `TypeError` 收场，且后者发生在载荷已装完之后。
   */
  private static readonly MANIFEST_SHAPE = Shape.objectOf({
    name: Shape.isString,
    version: Shape.isString,
    plugins: Shape.arrayOf(Shape.isObject),
    patches: Shape.arrayOf(Shape.isObject),
    signature: Shape.optional(Shape.isString),
    signatureEd25519: Shape.optional(Shape.isString),
    publisherPublicKey: Shape.optional(Shape.isString),
  });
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
  private collectEntries(dir: string, base: string, out: ZipEntry[]): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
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
   * 复制插件源目录；源目录缺失/不可读时归一为**可行动**错误（R4/p05-4）。
   *
   * `copyDir` 的 `readdirSync` 对不存在的目录抛裸 ENOENT（非 `AttestError`，且此时 staging
   * 已建），调用方看不出「发布物缺文件」。这里按 ENOENT 归一，其余错误原样上抛。
   * @param source 源目录。
   * @param target 目标目录。
   * @param name 插件名（错误定位用）。
   * @returns 无返回值。
   * @throws AttestError 源目录不存在/不可读时。
   */
  private copyDirInto(source: string, target: string, name: string): void {
    try {
      this.copyDir(source, target);
    } catch (error) {
      if (!PluginBundler.isEnoent(error)) {
        throw error;
      }
      throw new AttestError(
        ErrorCode.NOT_FOUND,
        `打包失败：插件 "${name}" 的源目录不存在或不可读: ${source}` +
          `（发布物缺文件；确认来源目录可用后重试，或用 plugin search 核对可用项）`,
      );
    }
  }

  /**
   * 是否 ENOENT（缺失路径）错误。
   * @param error 捕获值。
   * @returns 是 ENOENT 时为 true。
   */
  private static isEnoent(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { readonly code?: unknown }).code === 'ENOENT'
    );
  }

  /**
   * 收集清单声明的载荷摘要（`plugins/<name>/...` → sha256）。
   *
   * 2026-12-12 CR3（H1 残留）：第二轮只做了「清单项**有** `files` 才核对」——缺 `files` 时
   * 载荷完整性检查整体失效：拿一份合法签名的 bundled/url 包，追加
   * `plugins/<已装插件>/index.js`，签名照样验过，安装后覆盖可信插件入口。
   * 因此是否强制核对由**包里是否带载荷**决定（见 `unpackBundle`），不由清单自述决定。
   * @param refs 清单里的插件引用（来自外部 JSON，形状未受信）。
   * @returns 声明路径到摘要的映射。
   * @throws AttestError 声明形状非法或声明路径越界时。
   */
  private static declaredDigestsOf(refs: readonly BundlePluginRef[]): Map<string, string> {
    const declared = new Map<string, string>();
    for (const ref of refs) {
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
        if (!record.path.startsWith('plugins/') || !PluginBundler.isSafeRelative(record.path.slice('plugins/'.length))) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 的载荷声明路径越界: ${String(record.path)}`);
        }
        declared.set(record.path, record.sha256);
      }
    }
    return declared;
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
          const source = descriptor.installFrom.path;
          // R4/p05-4：来源自述可搜到但发布物缺失时，先把原因说清楚——否则 `copyDir` 的
          // `readdirSync` 会抛裸 ENOENT（非 AttestError，且此时 staging 已建）。
          if (descriptor.available === false) {
            throw new AttestError(
              ErrorCode.NOT_FOUND,
              `打包失败：插件 "${name}" 不可用——${descriptor.unavailableReason ?? '发布物缺失'}`,
            );
          }
          const dest = join(pluginsStaging, name);
          this.copyDirInto(source, dest, name);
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
      const parsed: unknown = JSON.parse(manifestEntry.data.toString('utf8'));
      if (!PluginBundler.MANIFEST_SHAPE(parsed)) {
        throw new AttestError(
          ErrorCode.INVALID_ARGUMENT,
          `bundle.json 形状非法（需要 {name: string, version: string, plugins: object[], patches: object[]}）——拒绝安装`,
        );
      }
      manifest = parsed as unknown as BundleManifest;
    } catch (error) {
      if (error instanceof AttestError) throw error;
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

    // 还原插件目录（仅 plugins/ 前缀的条目）：CR2 H1 载荷完整性、CR2 M18 staging、CR3 换入顺序，
    // 详见 `installPayload`。
    const installed = await this.installPayload(entries, manifest.plugins, { options, publisherAnchored });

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
   * 把「未锚定载荷自述可信来源」降级为 `remote`（Worker 隔离）。
   *
   * 载荷里的 `attestkern.plugin.json` 是外部字节，`source` 是装载期的信任开关；未锚定的包
   * （没有 Ed25519 签名、或公钥不在信任清单）没有任何资格声明自己是 `local`/`bundled`。
   * 2026-12-12 CR5（回归）：这里**改写**而不是拒绝——`packBundle` 会原样复制
   * `PluginRegistry.install` 落盘的清单（恒带 `source:'local'|'bundled'`），拒绝会让正常的
   * pack→unpack（未给信任清单）装不上。清单缺失/坏 JSON 由装载器按「不可信」处理，此处跳过。
   * @param manifestPath 载荷内插件清单路径。
   * @returns 无返回值。
   */
  private downgradeSelfDeclaredTrust(manifestPath: string): void {
    if (!existsSync(manifestPath)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      return; // 坏 JSON 已在装载期按不可信处理。
    }
    if (!Shape.isObject(parsed)) return;
    const source = parsed.source;
    if (source !== 'local' && source !== 'bundled') return;
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ ...parsed, source: 'remote' }, null, 2)}\n`,
      'utf8',
    );
  }

  /**
   * 安装包内载荷：按清单摘要逐文件核对 → 写 staging → 逐插件原子换入。
   *
   * 2026-12-12 CR2 H1：签名只覆盖清单，必须按清单里的文件摘要逐条核对载荷；
   * CR2 M18：先写 staging，全部校验通过后再逐个原子换入（失败不留半装目录）；
   * CR3：完整性由「包里是否带载荷」决定（清单项可合法无 `files`，那类包也不该有 `plugins/**`）；
   * CR4：未锚定的包不得让载荷自述「可信来源」`source: local|bundled`（装载期据此决定
   * 走宿主 import 还是 Worker 隔离）——否则一份未签名包安装后即在宿主进程内执行。
   * @param entries zip 条目。
   * @param refs 清单里的插件引用（来自外部 JSON，形状未受信）。
   * @param target 安装目录、宿主根及发布者信任结论。
   * @returns 本次安装的插件名列表。
   */
  private async installPayload(
    entries: readonly ZipEntry[],
    refs: readonly BundlePluginRef[],
    target: { options: UnpackBundleOptions; publisherAnchored: boolean },
  ): Promise<string[]> {
    const { options, publisherAnchored } = target;
    const { pluginsDir, home, workspaceDir: workspaceRoot } = options;
    const releases = new PluginReleaseStore({ pluginsDir, home, workspaceRoot });
    const locks: Awaited<ReturnType<PluginReleaseStore['lease']>>[] = [];
    // 还原插件目录（仅 plugins/ 前缀的条目）。
    // 2026-12-12 CR2 H1：签名只覆盖清单，必须按清单里的文件摘要逐条核对载荷；
    // CR2 M18：先写 staging，全部校验通过后再逐个原子换入（失败不留半装目录）。
    if (!Array.isArray(refs)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `bundle.json 缺 plugins 数组（拒绝按未声明载荷安装）`);
    }
    const declared = PluginBundler.declaredDigestsOf(refs);
    const payloadEntries = entries.filter((entry) => entry.name.startsWith('plugins/') && entry.name !== 'plugins/');
    // zip-slip 先于完整性判定：条目名来自外部 zip，越界路径必须按**文本规则**先拒，
    // 否则「未签名载荷」与「路径越界」会互相遮蔽，诊断不了真正的问题（用例按此断言）。
    for (const entry of payloadEntries) {
      if (!PluginBundler.isSafeRelative(entry.name.slice('plugins/'.length))) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 条目路径越界（拒绝 zip-slip）: ${String(entry.name)}`);
      }
    }
    // 载荷完整性由「包里是否带载荷」决定，不由清单自述决定：清单项可以合法地不带 `files`
    // （bundled/url 源本来就没有载荷），但那类包里**也不该**出现 `plugins/**` 条目。
    if (payloadEntries.length > 0 && declared.size === 0) {
      throw new AttestError(
        ErrorCode.VERIFICATION_FAILED,
        `bundle 含 ${String(payloadEntries.length)} 个载荷文件但清单未登记任何摘要（拒绝安装未签名载荷）`,
      );
    }
    const payloadPaths = new Set(payloadEntries.map((entry) => entry.name));
    for (const declaredPath of declared.keys()) {
      if (!payloadPaths.has(declaredPath)) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, `bundle 缺少已声明的载荷文件（拒绝按残缺载荷安装）: ${declaredPath}`);
      }
    }
    const requiresIntegrity = declared.size > 0;
    const stagingRoot = join(pluginsDir, `.staging-${randomBytes(6).toString('hex')}`);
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
        // 路径安全已在上面的预检里统一拒绝（这里不再重复判一遍，避免两份规则漂移）。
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
      // 2026-12-12 CR4（p05/p02）：未锚定的包不得让载荷自述可信来源。装载期只按磁盘清单的
      // `source` 决定「宿主进程内 import」还是「Worker 隔离」，未签名包写一行 `source:"local"`
      // 就能在下次启动时于宿主进程内执行。锚定是唯一可以把「可信来源」带进产物的凭据；
      // 未锚定时把自述降级为 `remote`（Worker 隔离）后再换入——不拒绝安装（`packBundle`
      // 自家产物恒带 source，拒绝会误伤正常 pack→unpack），但绝不放行进进程内执行。
      if (!publisherAnchored) {
        for (const pluginName of installed) {
          this.downgradeSelfDeclaredTrust(join(stagingRoot, pluginName, 'attestkern.plugin.json'));
        }
      }
      // 在第一项发生替换之前检查整个包。受管插件只能经过审批和迁移链切换。
      for (const name of [...installed].sort()) {
        locks.push(await releases.lease(name, 'write'));
        if (releases.current(name) || releases.pending().includes(name)) {
          throw new AttestError(ErrorCode.CONFLICT, `受管插件须通过 upgrade 升级: ${name}`);
        }
      }
      for (const pluginName of installed) {
        const from = join(stagingRoot, pluginName);
        const to = join(pluginsDir, pluginName);
        // 换入顺序：旧目录先改名让位 → 新目录就位 → 删旧目录。直接 `rm -rf` 后在原位置
        // rename 的窗口里崩溃，会让「已装插件」整目录消失（2026-12-12 CR3：staging 只解决
        // 了「校验失败留下半装」，没解决换入窗口）。
        const backup = `${to}.prev-${randomBytes(4).toString('hex')}`;
        const hadExisting = existsSync(to);
        if (hadExisting) {
          this.writer.renamePathSync(to, backup);
        }
        try {
          this.writer.renamePathSync(from, to);
        } catch (swapError) {
          if (hadExisting) {
            this.writer.renamePathSync(backup, to);
          }
          throw swapError;
        }
        if (hadExisting) {
          rmSync(backup, { recursive: true, force: true });
        }
      }
    } finally {
      for (const lock of locks.reverse()) lock.release();
      rmSync(stagingRoot, { recursive: true, force: true });
    }
    return installed;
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
