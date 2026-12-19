/**
 * 工作区信任策略（restricted 默认 + policy floor + TOFU）。
 *
 * ## 为什么需要
 *
 * 配置分层会合并**工作区输入**：项目级 `attestkern.json`、项目 `profiles/*.json`、
 * `.attestkern/bundle-patches/*.json`。这些层可以声明：
 * - `mcpServers`：`serve` / `exec` 启动时直接 spawn 子进程；
 * - `approval` / `sandbox` / `escalation`：把审批与隔离降到最低；
 * - `baseUrl` / `providerKeys`：改变凭据去向；
 * - `permission` / `ssrfPolicy` / `rbac`：放宽工具与出站策略。
 *
 * 于是「clone 一个仓库 → npm start」的信任边界，等于「执行仓库里的配置」。本类把这条边界
 * 显式化：未信任工作区只应用**只读语义键**（model/reasoning/storage 等），权威键逐条忽略并
 * 打印发现式清单；用户显式 `--trust-workspace` 后写入用户级 trust.json（TOFU 指纹）。
 *
 * ## 不做什么
 *
 * - 不替代插件签名/进程隔离：本类只管「工作区配置」，插件签名管「插件制品」；
 * - 不防本机恶意软件：能改用户级 trust.json 的人已经拥有该用户权限；
 * - 不做交互式 y/N：`serve` 是常驻进程，交互式确认会挂住自动化；默认 restricted +
 *   显式旗标是可脚本化的 fail-closed。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import type {
WorkspaceTrustDecision,
WorkspaceTrustIgnoredKey,
WorkspaceTrustSource,
} from '../../contracts/ports/config/workspaceTrust.ts';
import { ReportTexts } from '../util/reportTexts/reportTexts.ts';
import { TextBom } from '../util/textBom.ts';
import { ConfigKeyAliases } from './configKeyAliases.ts';
import { DpapiConfig } from './dpapiConfig.ts';
import type { WorkspaceTrustResolveOptions } from "./workspaceTrust/workspaceTrustResolveOptions.ts";
import { WorkspaceTrustStore } from './workspaceTrustStore.ts';
export type { WorkspaceTrustResolveOptions } from "./workspaceTrust/workspaceTrustResolveOptions.ts";

/** 权威键 → 摘要生成器；未列出的键不参与信任过滤。 */
const AUTHORITY_SUMMARIES: Readonly<Record<string, (value: unknown) => string>> = {
  mcpServers: (value) => {
    const servers = Array.isArray(value) ? value : [];
    const names = servers
      .map((entry) =>
        typeof entry === 'object' && entry !== null
          ? String((entry as Record<string, unknown>)['name'] ?? '?')
          : '?',
      )
      .slice(0, 5);
    return ReportTexts.workspaceTrust('summaryMcpServers', {
      count: String(servers.length),
      names:
        names.length > 0
          ? ReportTexts.workspaceTrust('summaryMcpServersNames', { names: names.join(', ') })
          : '',
    });
  },
  approval: (value) => String(value),
  sandbox: (value) => String(value),
  escalation: (value) => String(value),
  elevatedSandbox: (value) => String(value),
  baseUrl: (value) => String(value),
  apiKey: () => '<redacted>',
  apiKeyDpapi: () => '<redacted>',
  providerKeys: (value) => {
    const keys =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.keys(value as Record<string, unknown>)
        : [];
    return keys.length > 0
      ? ReportTexts.workspaceTrust('summaryProviderKeys', { keys: keys.join(', ') })
      : ReportTexts.workspaceTrust('summaryProviderKeysDeclared');
  },
  providerKeysDpapi: () => ReportTexts.workspaceTrust('summaryProviderKeysDpapi'),
  providerPresets: (value) =>
    ReportTexts.workspaceTrust('summaryProviderPresets', {
      count: Array.isArray(value) ? String(value.length) : '?',
    }),
  permission: () => ReportTexts.workspaceTrust('summaryPermission'),
  ssrfPolicy: () => ReportTexts.workspaceTrust('summarySsrfPolicy'),
  rbac: () => ReportTexts.workspaceTrust('summaryRbac'),
  // 能力数据流防火墙（M59）：mode=off 会关闭执行前能力裁决 ⇒ 属权威键（未信任工作区不得降档）。
  capflow: (value) => String(value),
  pluginProfile: (value) => String(value),
  capability: () => ReportTexts.workspaceTrust('summaryCapability'),
  skills: (value) =>
    ReportTexts.workspaceTrust('summarySkills', {
      count: Array.isArray(value) ? String(value.length) : '?',
    }),
  modelRouter: () => ReportTexts.workspaceTrust('summaryModelRouter'),
  decisionEngine: () => ReportTexts.workspaceTrust('summaryDecisionEngine'),
  evolutionRlvr: () => ReportTexts.workspaceTrust('summaryEvolutionRlvr'),
  longTermMemoryKeyFile: () => ReportTexts.workspaceTrust('summaryLongTermMemoryKeyFile'),
  storageDir: (value) =>
    ReportTexts.workspaceTrust('summaryStorageDir', { value: String(value) }),
  media: () => ReportTexts.workspaceTrust('summaryMedia'),
  // 工作区根是**运行时边界**：项目级配置若能改它，就能把沙箱/工具根指向任意目录。
  workspace: (value) =>
    ReportTexts.workspaceTrust('summaryWorkspace', { value: String(value) }),
  workspaces: (value) =>
    ReportTexts.workspaceTrust('summaryWorkspaces', {
      count: Array.isArray(value) ? String(value.length) : '?',
    }),
  costBudgetUsd: (value) =>
    ReportTexts.workspaceTrust('summaryCostBudgetUsd', { value: String(value) }),
  turnCostEnvelopeUsd: (value) =>
    ReportTexts.workspaceTrust('summaryTurnCostEnvelopeUsd', { value: String(value) }),
  costBudgetSoftRatio: (value) =>
    ReportTexts.workspaceTrust('summaryCostBudgetSoftRatio', { value: String(value) }),
  costBudgetOnExceed: (value) =>
    ReportTexts.workspaceTrust('summaryCostBudgetOnExceed', { value: String(value) }),
  // 模型重试旋钮（阶段 1 配置单源）：与熔断同族，未信任工作区不得改重试次数/退避。
  modelRetry: (value) =>
    ReportTexts.workspaceTrust('summaryModelRetry', { value: String(value) }),
  modelRetryMaxAttempts: (value) =>
    ReportTexts.workspaceTrust('summaryModelRetryMaxAttempts', { value: String(value) }),
  modelRetryBaseDelayMs: (value) =>
    ReportTexts.workspaceTrust('summaryModelRetryBaseDelayMs', { value: String(value) }),
  modelCircuitBreaker: (value) =>
    ReportTexts.workspaceTrust('summaryModelCircuitBreaker', { value: String(value) }),
  modelCircuitBreakerThreshold: (value) =>
    ReportTexts.workspaceTrust('summaryModelCircuitBreakerThreshold', { value: String(value) }),
  modelCircuitBreakerOpenMs: (value) =>
    ReportTexts.workspaceTrust('summaryModelCircuitBreakerOpenMs', { value: String(value) }),
  longTermMemoryEncryption: (value) =>
    ReportTexts.workspaceTrust('summaryLongTermMemoryEncryption', { value: String(value) }),
  // 运维旋钮段（limits.*：超时/并发/输出上限/保留策略）。项目级能改它 ⇒ 可放大资源占用
  // （并发调爆、超时无限、清扫关闭），归权威键：未信任工作区忽略并提示，显式信任后生效。
  limits: () => ReportTexts.workspaceTrust('summaryLimits'),
  // 插件栈（2026-11-11 审计 P0）：`plugin.enabled` 会让组合根 `import()` 工作区内的插件
  // 代码（PluginLoader.loadInstalledPlugins）。未信任工作区若能开启它，"clone 一个仓库 →
  // 启动"就等于执行仓库自带 JS。摘要不复制目录/权限清单（避免把攻击面原文回显给用户）。
  plugin: () => ReportTexts.workspaceTrust('summaryPlugin'),
  // 统计放权（2026-11-11 审计 P0）：`calibratedAutonomy.enabled` 是内核**唯一**的统计放权点，
  // 校准达标后可不经内层审批直接放行升级；它必须和 approval/escalation 同级受信任闸约束。
  calibratedAutonomy: () => ReportTexts.workspaceTrust('summaryCalibratedAutonomy'),
  // 长期记忆准入（2026-11-11 审计 P0）：关掉它等于关掉记忆的准入/溯源，属放权语义。
  longTermMemoryGovernance: (value) =>
    ReportTexts.workspaceTrust('summaryLongTermMemoryGovernance', { value: String(value) }),
  // R1 挂起协议开关：开启后审批超时不再 deny 而是挂起等宿主恢复——未信任工作区不得改
  // 审批超时语义（与 approval 同级受信任闸约束）。
  approvalSuspend: (value) => String(value),
};

/** policy floor：即使信任工作区，这些「降权值」也只能由 CLI 显式给出。 */
const POLICY_FLOOR: Readonly<Record<string, readonly string[]>> = {
  approval: ['auto'],
  sandbox: ['passthrough'],
  escalation: ['auto'],
  elevatedSandbox: ['passthrough'],
};

/**
 * 同族键：明文与 DPAPI 密文是同一份凭据的两种形态，过滤时必须一起删。
 * 否则 `readStrict` 解出 `apiKey`、决策只看到 `apiKeyDpapi` 时会漏掉明文。
 */
const KEY_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  apiKey: ['apiKey', 'apiKeyDpapi'],
  apiKeyDpapi: ['apiKey', 'apiKeyDpapi'],
  providerKeys: ['providerKeys', 'providerKeysDpapi'],
  providerKeysDpapi: ['providerKeys', 'providerKeysDpapi'],
};

/**
 * 未信任工作区仍可应用的**只读语义键**（其余键一律按权威键处理）。
 *
 * 这张表是「分类全覆盖」判据的另一半：`tests/unit/workspaceTrust.test.ts` 会拿
 * `ConfigError.knownKeys()` 逐键核对 `SAFE_KEYS ∪ AUTHORITY_SUMMARIES`，新增配置键
 * 若没归类就直接变红——避免「未来加了一个可执行键，信任闸不认识它」的静默绕过。
 *
 * 2026-11-11 审计 P0：这张表曾漏掉 `plugin` / `calibratedAutonomy` /
 * `longTermMemoryGovernance` 三个权威键（注释还引用了一个不存在的判据文件），于是
 * 未信任工作区的项目级配置能把插件栈打开（加载工作区 JS）并放松审批升级。三键已补进
 * `AUTHORITY_SUMMARIES`，判据文件同时补上——**注释里承诺的判据必须真实存在**。
 */
const SAFE_KEYS: ReadonlySet<string> = new Set([
  'modelAdapter',
  'model',
  'reasoning',
  'storageAdapter',
  'maxSteps',
  // 2026-11-19（M117 配置孤儿清偿）：`contextWindow` 幽灵键删除——非 KNOWN_KEYS，
  // 文件层先拒绝，本分类条目死亡（分类全覆盖判据按 knownConfigKeys 逐键核对，本键永不入集）。
  'locale',
  // 聊天模式（Web UI 偏好，2026-10-31）：只影响「任务中再发消息怎么处理」，不触碰权限/沙箱，
  // 属只读语义键；未信任工作区也允许应用，避免切换项目后设置被静默忽略。
  'chatMode',
  'extends',
  // 插话（interjection：相关词/预算）：`InterjectionConfigValidator` 明确其为非敏感词表，
  // 不触碰权限/沙箱/资源上限，属只读语义键（2026-11-11 审计：已知键里唯一有意免分类的）。
  'interjection',
  // 检索供给（M60）：mode/预算只影响「每步注入多少会话历史回忆」，不触碰权限/沙箱/资源上限
  // （注入内容恒过注入守卫并标 untrusted-content），属只读语义键。
  'retrievalContext',
  // 语义召回（M61）：嵌入适配器开关只影响检索路形态（BM25/混合），不触碰权限/沙箱/资源上限，
  // 属只读语义键（降档在诊断如实呈现）。
  'semanticRecall',
  // 上下文工程策略（M63）：降档阶梯只影响「降档时收紧多深」，不触碰权限/沙箱，属只读语义键
  // （收紧方向只会更省，不会放大资源占用）。
  'contextPolicy',
  // 确定性读缓存（M56）：只影响读路径命中/失效，不授予权限、不改变门禁；缓存 key 含
  // workspace generation，不会跨写入复用旧读。
  'toolCache',
]);

/**
 * 工作区信任策略（纯逻辑 + 仅读配置文件的 IO）。
 */
export class WorkspaceTrust {
  /**
   * 该配置键是否已被「安全/权威」分类（供全覆盖判据使用）。
   * @param key 顶层配置键。
   * @returns 已归类为 true。
   */
  public static isClassified(key: string): boolean {
    return SAFE_KEYS.has(key) || key in AUTHORITY_SUMMARIES;
  }

  /**
   * 计算信任决策。
   * @param options 工作区/路径/授权信息。
   * @returns 决策（含 requested/ignored 与告警）。
   */
  public static resolve(options: WorkspaceTrustResolveOptions): WorkspaceTrustDecision {
    const store = new WorkspaceTrustStore(options.userHomedir);
    const configHash = WorkspaceTrust.hashOf(options);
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
    const layers = WorkspaceTrust.readLayers(options);
    const requested = layers.flatMap((layer) =>
      WorkspaceTrust.entriesOf(layer.source, layer.value, 'untrusted'),
    );
    const ignored = trusted
      ? layers.flatMap((layer) =>
          WorkspaceTrust.entriesOf(layer.source, layer.value, 'policy-floor'),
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
   * 按决策过滤一层配置（只删被忽略的顶层键；user/env 层不得传入）。
   * @param layer 原始层。
   * @param source 层来源（project/profile/bundle）。
   * @param decision 信任决策。
   * @returns 过滤后的层（无变化时返回原对象）。
   */
  public static filter(
    layer: Partial<FileConfig> | undefined,
    source: WorkspaceTrustSource,
    decision: WorkspaceTrustDecision | undefined,
  ): Partial<FileConfig> | undefined {
    if (layer === undefined || decision === undefined) {
      return layer;
    }
    const keys = new Set(
      decision.ignored.filter((entry) => entry.source === source).map((entry) => entry.key),
    );
    // 以**实际层内容**再兜底一次，而不是只信决策时的快照：
    // - restricted：删掉层里所有权威键（覆盖 TOCTOU / 决策漏看的别名形态）；
    // - trusted：删掉层里触碰 policy floor 的降权值。
    // decision.ignored 仍保留为可读报告（键/来源/原因），但不作为安全性的唯一依据。
    const actual = layer as Record<string, unknown>;
    for (const [rawKey, value] of Object.entries(actual)) {
      const canonical = ConfigKeyAliases.canonical(rawKey);
      if (decision.mode === 'restricted' && canonical in AUTHORITY_SUMMARIES) {
        keys.add(canonical);
        // 2026-11-11 审计 P1：层里可能用**别名**存储（`base_url` / bundle 补丁层），
        // 只删规范键等于没删——别名形态会绕过信任闸。原键与规范键一起删。
        keys.add(rawKey);
      }
      if (decision.mode === 'trusted') {
        const floor = POLICY_FLOOR[canonical];
        if (floor !== undefined && floor.includes(String(value))) {
          keys.add(canonical);
          keys.add(rawKey);
        }
      }
    }
    if (keys.size === 0) {
      return layer;
    }
    const out: Record<string, unknown> = { ...actual };
    for (const key of keys) {
      for (const variant of KEY_FAMILIES[key] ?? [key]) {
        delete out[variant];
      }
    }
    return out as Partial<FileConfig>;
  }

  /**
   * 生成人类可读的发现式清单（无内容时返回空数组，避免每次启动刷屏）。
   * @param decision 信任决策。
   * @returns 行数组。
   */
  public static describe(decision: WorkspaceTrustDecision): readonly string[] {
    const tag = ReportTexts.workspaceTrust('tag');
    const lines: string[] = [];
    if (decision.warnings.length > 0) {
      lines.push(...decision.warnings.map((warning) => `${tag} ${warning}`));
    }
    if (decision.ignored.length === 0) {
      if (decision.granted) {
        lines.push(
          ReportTexts.workspaceTrust('granted', {
            tag,
            workspace: decision.workspace,
          }),
        );
      }
      return lines;
    }
    lines.push(
      decision.mode === 'trusted'
        ? ReportTexts.workspaceTrust('trustedFloorHeader', {
            tag,
            workspace: decision.workspace,
          })
        : ReportTexts.workspaceTrust('untrustedHeader', {
            tag,
            workspace: decision.workspace,
          }),
    );
    for (const entry of decision.ignored) {
      const reason =
        entry.reason === 'policy-floor'
          ? ReportTexts.workspaceTrust('reasonPolicyFloor')
          : ReportTexts.workspaceTrust('reasonUntrusted');
      lines.push(
        ReportTexts.workspaceTrust('entry', {
          key: entry.key,
          summary: entry.summary,
          source: entry.source,
          reason,
        }),
      );
    }
    if (decision.mode === 'restricted') {
      lines.push(ReportTexts.workspaceTrust('retryHint'));
      lines.push(ReportTexts.workspaceTrust('recordHint'));
    }
    return lines;
  }

  /**
   * 计算工作区配置指纹（项目配置 + 项目 profile 目录 + bundle patches）。
   * @param options 路径信息。
   * @returns sha256 十六进制。
   */
  private static hashOf(options: WorkspaceTrustResolveOptions): string {
    const files = new Set<string>();
    if (options.projectPath !== undefined) {
      files.add(resolve(options.projectPath));
    }
    if (options.profilePath !== undefined) {
      files.add(resolve(options.profilePath));
      for (const sibling of WorkspaceTrust.siblingJsonFiles(options.profilePath)) {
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
        hash.update(readFileSync(file));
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
  private static readLayers(
    options: WorkspaceTrustResolveOptions,
  ): readonly { source: WorkspaceTrustSource; value: Record<string, unknown> }[] {
    const layers: { source: WorkspaceTrustSource; value: Record<string, unknown> }[] = [];
    const project = WorkspaceTrust.readJson(options.projectPath);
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
      const value = WorkspaceTrust.readBundleLayer(file);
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
  private static readBundleLayer(file: string): Record<string, unknown> | undefined {
    const raw = WorkspaceTrust.readRawJson(file);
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
      return WorkspaceTrust.restoreDpapiDeclarations(
        DpapiConfig.open(out as unknown as FileConfig) as unknown as Record<string, unknown>,
        out,
      );
    } catch {
      return undefined;
    }
  }

  /**
   * 回填 DPAPI 声明键（`DpapiConfig.open` 会删掉它们，但信任清单需要看见「这一层写了凭据」）。
   * @param opened 解密后的层内容。
   * @param source 解密前的原始层内容。
   * @returns 含声明键的层内容（明文/密文并存**仅限信任清单内部**，不回流配置）。
   */
  private static restoreDpapiDeclarations(
    opened: Record<string, unknown>,
    source: Record<string, unknown>,
  ): Record<string, unknown> {
    for (const key of ['apiKeyDpapi', 'providerKeysDpapi'] as const) {
      if (key in source) opened[key] = source[key];
    }
    return opened;
  }

  /**
   * 从一层配置里挑出权威键（或 policy floor 违规项）。
   * @param source 层来源。
   * @param layer 层内容。
   * @param reason 过滤原因（untrusted = 全部权威键；policy-floor = 仅违规值）。
   * @returns 条目数组。
   */
  private static entriesOf(
    source: WorkspaceTrustSource,
    layer: Record<string, unknown>,
    reason: 'untrusted' | 'policy-floor',
  ): WorkspaceTrustIgnoredKey[] {
    const out: WorkspaceTrustIgnoredKey[] = [];
    for (const [rawKey, value] of Object.entries(layer)) {
      const key = ConfigKeyAliases.canonical(rawKey);
      if (!(key in AUTHORITY_SUMMARIES)) continue;
      const floor = POLICY_FLOOR[key];
      if (reason === 'policy-floor') {
        if (floor === undefined || !floor.includes(String(value))) {
          continue;
        }
      }
      out.push({
        key,
        source,
        reason,
        // `key in AUTHORITY_SUMMARIES` 已保证命中 ⇒ 生成器恒存在（断言只为去掉不可达兜底）。
        summary: (AUTHORITY_SUMMARIES[key] as (value: unknown) => string)(value),
      });
    }
    return out;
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
  private static readJson(file: string | undefined): Record<string, unknown> | undefined {
    const parsed = WorkspaceTrust.readRawJson(file);
    if (parsed === undefined) {
      return undefined;
    }
    try {
      const canonical: Record<string, unknown> = {};
      for (const [rawKey, value] of Object.entries(parsed)) {
        canonical[ConfigKeyAliases.canonical(rawKey)] = value;
      }
      const opened = DpapiConfig.open(canonical as unknown as FileConfig) as unknown as Record<
        string,
        unknown
      >;
      return WorkspaceTrust.restoreDpapiDeclarations(opened, canonical);
    } catch {
      return undefined;
    }
  }

  /**
   * 读取原始 JSON 对象（只剥 BOM；不做键归一化/解密）。
   * @param file 文件路径。
   * @returns 对象或 undefined。
   */
  private static readRawJson(file: string | undefined): Record<string, unknown> | undefined {
    if (file === undefined || !existsSync(file)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(TextBom.strip(readFileSync(file, 'utf8'))) as unknown;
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
  private static siblingJsonFiles(profilePath: string): readonly string[] {
    try {
      const dir = dirname(resolve(profilePath));
      return readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => join(dir, name));
    } catch {
      return [];
    }
  }
}
