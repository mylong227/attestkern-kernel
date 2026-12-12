import { readFileSync } from 'node:fs';
/**
 * 内核环境变量登记表与唯一读取入口。
 *
 * 2026-11-22 架构收敛：此前 `process.env` 直读散落在 40 多个模块（140 处），
 * 变量名是裸字符串、默认值在调用点、测试只能靠改真实进程环境。现在：
 *
 *  - `ENV`：全部 `ATTESTKERN_*` 的**唯一登记表**（键 = 语义名，值 = 进程环境名）；
 *  - `KernelEnv`：唯一允许触碰 `process.env` 的类（`boundary:check` 规则 8 机检）；
 *  - 调用方只写 `KernelEnv.raw(ENV.repoMap)` 这类带类型的读取，变量名拼错 = 编译错。
 *
 * 读取**不缓存**：测试与宿主仍可在运行期改 `process.env`（既有判据依赖这一点）；
 * 需要快照语义的调用方自己取 `KernelEnv.current()` 保存。
 */
export const ENV = {
  agentsSkills: 'ATTESTKERN_AGENTS_SKILLS',
  allowLocalNative: 'ATTESTKERN_ALLOW_LOCAL_NATIVE',
  allowRemotePlugins: 'ATTESTKERN_ALLOW_REMOTE_PLUGINS',
  apiKey: 'ATTESTKERN_API_KEY',
  approval: 'ATTESTKERN_APPROVAL',
  approvalSuspend: 'ATTESTKERN_APPROVAL_SUSPEND',
  baseUrl: 'ATTESTKERN_BASE_URL',
  browserEngine: 'ATTESTKERN_BROWSER_ENGINE',
  cacheHitWarn: 'ATTESTKERN_CACHE_HIT_WARN',
  cdpEndpoint: 'ATTESTKERN_CDP_ENDPOINT',
  chromePath: 'ATTESTKERN_CHROME_PATH',
  cliBin: 'ATTESTKERN_CLI_BIN',
  containerBin: 'ATTESTKERN_CONTAINER_BIN',
  containerImage: 'ATTESTKERN_CONTAINER_IMAGE',
  contextShapers: 'ATTESTKERN_CONTEXT_SHAPERS',
  contextWindow: 'ATTESTKERN_CONTEXT_WINDOW',
  egressAllowHosts: 'ATTESTKERN_EGRESS_ALLOW_HOSTS',
  egressAllowPorts: 'ATTESTKERN_EGRESS_ALLOW_PORTS',
  egressAllowPrivate: 'ATTESTKERN_EGRESS_ALLOW_PRIVATE',
  egressProxy: 'ATTESTKERN_EGRESS_PROXY',
  elevatedSandbox: 'ATTESTKERN_ELEVATED_SANDBOX',
  embedBatch: 'ATTESTKERN_EMBED_BATCH',
  embedPreload: 'ATTESTKERN_EMBED_PRELOAD',
  embeddingCacheDir: 'ATTESTKERN_EMBEDDING_CACHE_DIR',
  embeddingOffline: 'ATTESTKERN_EMBEDDING_OFFLINE',
  escalation: 'ATTESTKERN_ESCALATION',
  ffmpegPath: 'ATTESTKERN_FFMPEG_PATH',
  ffprobePath: 'ATTESTKERN_FFPROBE_PATH',
  gcKeep: 'ATTESTKERN_GC_KEEP',
  gcMaxAgeDays: 'ATTESTKERN_GC_MAX_AGE_DAYS',
  gcMaxBytes: 'ATTESTKERN_GC_MAX_BYTES',
  hfEndpoint: 'ATTESTKERN_HF_ENDPOINT',
  home: 'ATTESTKERN_HOME',
  intentPolicy: 'ATTESTKERN_INTENT_POLICY',
  logLevel: 'ATTESTKERN_LOG_LEVEL',
  longHorizon: 'ATTESTKERN_LONG_HORIZON',
  longHorizonTask: 'ATTESTKERN_LONG_HORIZON_TASK',
  longHorizonVerify: 'ATTESTKERN_LONG_HORIZON_VERIFY',
  loopMaxMs: 'ATTESTKERN_LOOP_MAX_MS',
  loopSoftMs: 'ATTESTKERN_LOOP_SOFT_MS',
  loopguard: 'ATTESTKERN_LOOPGUARD',
  maintenance: 'ATTESTKERN_MAINTENANCE',
  maintenanceIntervalHours: 'ATTESTKERN_MAINTENANCE_INTERVAL_HOURS',
  maxOutputTokens: 'ATTESTKERN_MAX_OUTPUT_TOKENS',
  maxSteps: 'ATTESTKERN_MAX_STEPS',
  mcpAllowToolChanges: 'ATTESTKERN_MCP_ALLOW_TOOL_CHANGES',
  mcpAllowlist: 'ATTESTKERN_MCP_ALLOWLIST',
  mcpProtocol: 'ATTESTKERN_MCP_PROTOCOL',
  mcpRequestStateSecret: 'ATTESTKERN_MCP_REQUEST_STATE_SECRET',
  mcpServeProtocol: 'ATTESTKERN_MCP_SERVE_PROTOCOL',
  mcpTokensFile: 'ATTESTKERN_MCP_TOKENS_FILE',
  memoryForgetting: 'ATTESTKERN_MEMORY_FORGETTING',
  memoryGovernance: 'ATTESTKERN_MEMORY_GOVERNANCE',
  memoryPrimer: 'ATTESTKERN_MEMORY_PRIMER',
  memoryTrustedOnly: 'ATTESTKERN_MEMORY_TRUSTED_ONLY',
  model: 'ATTESTKERN_MODEL',
  modelAdapter: 'ATTESTKERN_MODEL_ADAPTER',
  modelRequestTimeoutMs: 'ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS',
  nativeTokenAccounting: 'ATTESTKERN_NATIVE_TOKEN_ACCOUNTING',
  networkAllow: 'ATTESTKERN_NETWORK_ALLOW',
  planningGuard: 'ATTESTKERN_PLANNING_GUARD',
  planningMinActions: 'ATTESTKERN_PLANNING_MIN_ACTIONS',
  planningMinChars: 'ATTESTKERN_PLANNING_MIN_CHARS',
  pluginRequireOsSandbox: 'ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX',
  pluginRequireSignature: 'ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE',
  pluginWorkerPermission: 'ATTESTKERN_PLUGIN_WORKER_PERMISSION',
  /** Worker 进程环境契约（由 `WorkerSpawnSpecBuilder` 写入；worker 入口是独立进程，读同一组名字）。 */
  pluginWorkerSession: 'ATTESTKERN_PLUGIN_WORKER_SESSION',
  pluginEntry: 'ATTESTKERN_PLUGIN_ENTRY',
  pluginName: 'ATTESTKERN_PLUGIN_NAME',
  pluginWorkerMaxFrameBytes: 'ATTESTKERN_PLUGIN_WORKER_MAX_FRAME_BYTES',
  provenanceGuard: 'ATTESTKERN_PROVENANCE_GUARD',
  reasoning: 'ATTESTKERN_REASONING',
  registryUrl: 'ATTESTKERN_REGISTRY_URL',
  repoMap: 'ATTESTKERN_REPO_MAP',
  repoMapTtlMs: 'ATTESTKERN_REPO_MAP_TTL_MS',
  review: 'ATTESTKERN_REVIEW',
  reviewBlock: 'ATTESTKERN_REVIEW_BLOCK',
  reviewModel: 'ATTESTKERN_REVIEW_MODEL',
  sandbox: 'ATTESTKERN_SANDBOX',
  sandboxStrict: 'ATTESTKERN_SANDBOX_STRICT',
  selfVerifyTimeoutMs: 'ATTESTKERN_SELF_VERIFY_TIMEOUT_MS',
  semanticRecall: 'ATTESTKERN_SEMANTIC_RECALL',
  sessionsDir: 'ATTESTKERN_SESSIONS_DIR',
  shellPolicy: 'ATTESTKERN_SHELL_POLICY',
  /** shell 工具层的允许/拒绝程序名单（逗号分隔；只在 `ATTESTKERN_SHELL_POLICY=enforce` 时阻断）。 */
  shellAllow: 'ATTESTKERN_SHELL_ALLOW',
  shellDeny: 'ATTESTKERN_SHELL_DENY',
  skillBudgetChars: 'ATTESTKERN_SKILL_BUDGET_CHARS',
  /** 技能包验签的可信公钥（PEM；签名包不带它一律拒绝，见 `SkillManifestSigner`）。 */
  skillTrustedKey: 'ATTESTKERN_SKILL_TRUSTED_KEY',
  ssrfStrict: 'ATTESTKERN_SSRF_STRICT',
  storageAdapter: 'ATTESTKERN_STORAGE_ADAPTER',
  storageDir: 'ATTESTKERN_STORAGE_DIR',
  tmpDir: 'ATTESTKERN_TMP_DIR',
  toolDomainLocks: 'ATTESTKERN_TOOL_DOMAIN_LOCKS',
  toolExposure: 'ATTESTKERN_TOOL_EXPOSURE',
  turnSoftTokenBudget: 'ATTESTKERN_TURN_SOFT_TOKEN_BUDGET',
  turnTokenBudget: 'ATTESTKERN_TURN_TOKEN_BUDGET',
  vecCache: 'ATTESTKERN_VEC_CACHE',
  workspace: 'ATTESTKERN_WORKSPACE',
} as const;
import type { EnvName } from "./kernelEnv/envName.ts";
export type { EnvName } from "./kernelEnv/envName.ts";

/** 纯静态环境读取器：全仓唯一允许直接读 `process.env` 的类。 */
import { AsyncLocalStorage } from 'node:async_hooks';

export class KernelEnv {
  private static readonly CONTEXT = new AsyncLocalStorage<NodeJS.ProcessEnv>();

  public static withSnapshot<T>(environment: NodeJS.ProcessEnv, execute: () => T): T {
    return KernelEnv.CONTEXT.run(environment, execute);
  }
  private static readonly CHILD_KEYS = new Set(JSON.parse(readFileSync(new URL('../../../defaults/child-process-environment.json', import.meta.url), 'utf8')) as string[]);
  public static childProcess(): NodeJS.ProcessEnv {
    return Object.fromEntries(Object.entries(KernelEnv.current()).filter(
      ([name]) => KernelEnv.CHILD_KEYS.has(name.toUpperCase()),
    ));
  }

  /** 进程环境引用（唯一读取点；不复制，保持运行期可变语义）。 */
  private static readonly SOURCE: NodeJS.ProcessEnv = process.env;

  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 当前进程环境表（注入用；调用方不得修改它来做配置）。
   * @returns 进程环境对象。
   */
  public static current(): NodeJS.ProcessEnv {
    return KernelEnv.CONTEXT.getStore() ?? KernelEnv.SOURCE;
  }

  /**
   * 读取原始值。
   * @param name 登记名。
   * @returns 未设置时为 undefined。
   */
  public static raw(name: EnvName): string | undefined {
    return KernelEnv.current()[name];
  }

  /**
   * 读取去掉首尾空白后的文本；空串/未设置回落默认值。
   * @param name 登记名。
   * @param fallback 默认值。
   * @returns 生效文本。
   */
  public static text(name: EnvName, fallback = ''): string {
    const raw = KernelEnv.raw(name);
    if (raw === undefined || raw.trim() === '') return fallback;
    return raw.trim();
  }

  /**
   * 读取整数；未设置/非整数/低于 `min` 回落默认值（不抛错，调用方可见默认值）。
   * @param name 登记名。
   * @param fallback 默认值。
   * @param min 允许的最小值（含）。
   * @returns 生效整数。
   */
  public static int(name: EnvName, fallback: number, min = 1): number {
    const raw = KernelEnv.raw(name);
    if (raw === undefined || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) return fallback;
    return parsed;
  }

  /**
   * 读取布尔：`1` / `true` / `yes` / `on` 为真，`0` / `false` / `no` / `off` 为假；
   * 其他值回落默认值。
   * @param name 登记名。
   * @param fallback 默认值。
   * @returns 生效布尔。
   */
  public static bool(name: EnvName, fallback: boolean): boolean {
    const raw = KernelEnv.raw(name)?.trim().toLowerCase();
    if (raw === undefined || raw === '') return fallback;
    if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
    if (['0', 'false', 'no', 'off'].includes(raw)) return false;
    return fallback;
  }
}
