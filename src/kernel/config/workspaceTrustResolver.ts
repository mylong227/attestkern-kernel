import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import type {
WorkspaceTrustDecision,
WorkspaceTrustIgnoredKey,
WorkspaceTrustSource,
} from '../../contracts/ports/config/workspaceTrust.ts';
import { TextBom } from '../../foundation/textBom.ts';
import { ConfigKeyAliases } from './configKeyAliases.ts';
import { dpapiConfig } from './dpapiConfig.ts';
import type { WorkspaceTrustResolveOptions } from "./workspaceTrust/workspaceTrustResolveOptions.ts";
import { WorkspaceTrustStore } from './workspaceTrustStore.ts';

/** 按同一份文件来源计算指纹和权限清单，每次决策使用指定用户的授权记录。 */
export class WorkspaceTrustResolver {
  public constructor(
    private readonly files: {
      readonly read: (file: string) => Buffer;
      readonly exists: (file: string) => boolean;
      readonly list: (dir: string) => readonly string[];
    },
    private readonly storeFor: (home?: string) => Pick<WorkspaceTrustStore, 'check' | 'grant'>,
    private readonly open: typeof dpapiConfig.open,
  ) {}

  public resolve(
    options: WorkspaceTrustResolveOptions,
    entriesOf: (
      source: WorkspaceTrustSource,
      layer: Record<string, unknown>,
      reason: 'untrusted' | 'policy-floor',
    ) => WorkspaceTrustIgnoredKey[],
  ): WorkspaceTrustDecision {
    const store = this.storeFor(options.userHomedir);
    const configHash = this.hashOf(options);
    const check = store.check(options.workspace, configHash);
    const warnings: string[] = [...check.warnings];
    let granted = false;
    if (options.grant) {
      const result = store.grant(options.workspace, configHash, options.now);
      warnings.push(...result.warnings);
      // 写盘失败 ⇒ 本次也按未信任处理（不制造「启动 trusted、RPC restricted」的不一致）。
      granted = result.ok;
    }
    const trusted = granted || check.trusted;
    const layers = this.readLayers(options);
    const requested = layers.flatMap((layer) =>
      entriesOf(layer.source, layer.value, 'untrusted'),
    );
    const ignored = trusted
      ? layers.flatMap((layer) =>
          entriesOf(layer.source, layer.value, 'policy-floor'),
        )
      : requested;
    return {
      mode: trusted ? 'trusted' : 'restricted',
      workspace: resolve(options.workspace),
      configHash,
      requested,
      ignored,
      granted,
      warnings,
    };
  }

  /**
   * 计算工作区配置指纹（项目配置 + 项目 profile 目录 + bundle patches）。
   * @param options 路径信息。
   * @returns sha256 十六进制。
   */
  private hashOf(options: WorkspaceTrustResolveOptions): string {
    const files = new Set<string>();
    if (options.projectPath !== undefined) {
      files.add(resolve(options.projectPath));
    }
    if (options.profilePath !== undefined) {
      files.add(resolve(options.profilePath));
      for (const sibling of this.siblingJsonFiles(options.profilePath)) {
        files.add(sibling);
      }
    }
    for (const file of options.bundleFiles ?? []) {
      files.add(resolve(file));
    }
    const hash = createHash('sha256');
    hash.update('attestkern-workspace-trust-v1\0');
    hash.update(WorkspaceTrustStore.normalize(options.workspace));
    for (const file of [...files].sort()) {
      hash.update('\0');
      hash.update(file);
      hash.update('\0');
      try {
        hash.update(this.files.read(file));
      } catch {
        hash.update('<missing>');
      }
    }
    // 合并后的 profile 也要进指纹：`extends` 可能指向工作区外（`../x.json`），
    // 仅哈希同目录文件会漏掉父链内容变化。
    if (options.profileLayer !== undefined) {
      hash.update('\0profile-layer\0');
      hash.update(JSON.stringify(options.profileLayer));
    }
    return hash.digest('hex');
  }

  /**
   * 读取工作区层（项目/profile/bundle），用于发现清单与 policy floor 检测。
   * @param options 路径信息。
   * @returns 层数组（顺序固定）。
   */
  private readLayers(
    options: WorkspaceTrustResolveOptions,
  ): readonly { source: WorkspaceTrustSource; value: Record<string, unknown> }[] {
    const layers: { source: WorkspaceTrustSource; value: Record<string, unknown> }[] = [];
    const project = this.readJson(options.projectPath);
    if (project !== undefined) {
      layers.push({ source: 'project', value: project });
    }
    if (options.profileLayer !== undefined) {
      layers.push({
        source: 'profile',
        value: options.profileLayer as unknown as Record<string, unknown>,
      });
    }
    for (const file of options.bundleFiles ?? []) {
      const value = this.readBundleLayer(file);
      if (value !== undefined) {
        layers.push({ source: 'bundle', value });
      }
    }
    return layers;
  }

  /**
   * 把 bundle patch 文件展开为 `{ key: value }` 形态（其磁盘结构是 `{ patches: [...] }`）。
   * @param file 补丁文件路径。
   * @returns 展开后的配置对象；非法/无 patches 返回 undefined。
   */
  private readBundleLayer(file: string): Record<string, unknown> | undefined {
    const raw = this.readRawJson(file);
    if (raw === undefined || !Array.isArray(raw['patches'])) {
      return undefined;
    }
    const out: Record<string, unknown> = {};
    for (const entry of raw['patches'] as readonly unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue;
      const record = entry as Record<string, unknown>;
      if (typeof record['key'] === 'string') {
        out[ConfigKeyAliases.canonical(record['key'])] = record['value'];
      }
    }
    try {
      return this.restoreDpapiDeclarations(
        this.open(out as unknown as FileConfig) as unknown as Record<string, unknown>,
        out,
      );
    } catch {
      return undefined;
    }
  }

  /**
   * 回填 DPAPI 声明键（`dpapiConfig.open` 会删掉它们，但信任清单需要看见「这一层写了凭据」）。
   * @param opened 解密后的层内容。
   * @param source 解密前的原始层内容。
   * @returns 含声明键的层内容（明文/密文并存**仅限信任清单内部**，不回流配置）。
   */
  private restoreDpapiDeclarations(
    opened: Record<string, unknown>,
    source: Record<string, unknown>,
  ): Record<string, unknown> {
    for (const key of ['apiKeyDpapi', 'providerKeysDpapi'] as const) {
      if (key in source) opened[key] = source[key];
    }
    return opened;
  }

  /**
   * 读取并归一化一层 JSON（BOM + 键别名 + DPAPI 解密）。
   *
   * 必须与 `ConfigFile.readStrict` 走同一条归一化：否则 BOM/`base_url`/`apiKeyDpapi`
   * 会出现「实际加载了、决策没看见」的绕过（2026-10-22 评审实测）。
   * 缺失/非法返回 undefined；真正的 fail-closed 由随后的 `readStrict` 负责。
   * @param file 文件路径。
   * @returns 归一化后的对象或 undefined。
   */
  private readJson(file: string | undefined): Record<string, unknown> | undefined {
    const parsed = this.readRawJson(file);
    if (parsed === undefined) {
      return undefined;
    }
    try {
      const canonical: Record<string, unknown> = {};
      for (const [rawKey, value] of Object.entries(parsed)) {
        canonical[ConfigKeyAliases.canonical(rawKey)] = value;
      }
      const opened = this.open(canonical as unknown as FileConfig) as unknown as Record<
        string,
        unknown
      >;
      return this.restoreDpapiDeclarations(opened, canonical);
    } catch {
      return undefined;
    }
  }

  /**
   * 读取原始 JSON 对象（只剥 BOM；不做键归一化/解密）。
   * @param file 文件路径。
   * @returns 对象或 undefined。
   */
  private readRawJson(file: string | undefined): Record<string, unknown> | undefined {
    if (file === undefined || !this.files.exists(file)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(TextBom.strip(this.files.read(file).toString('utf8'))) as unknown;
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 列出 profile 同目录下的 JSON 文件（含父 profile；内容变化也会让指纹失效）。
   * @param profilePath profile 路径。
   * @returns 绝对路径数组（不含自身）。
   */
  private siblingJsonFiles(profilePath: string): readonly string[] {
    try {
      const dir = dirname(resolve(profilePath));
      return this.files.list(dir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => join(dir, name));
    } catch {
      return [];
    }
  }
}

export const workspaceTrustResolver = new WorkspaceTrustResolver(
  { read: readFileSync, exists: existsSync, list: readdirSync },
  (home) => new WorkspaceTrustStore(home),
  (config) => dpapiConfig.open(config),
);
