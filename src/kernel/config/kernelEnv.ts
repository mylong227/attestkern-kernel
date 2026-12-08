import { readFileSync } from 'node:fs';
/**
 * 内核环境变量登记表与唯一读取入口。
 *
 * 2026-11-22 架构收敛：此前 `process.env` 直读散落在 40 多个模块（140 处），
 * 变量名是裸字符串、默认值在调用点、测试只能靠改真实进程环境。现在：
 *
 *  - `ENV`：73 个 `OMNI_*` 的**唯一登记表**（键 = 语义名，值 = 进程环境名）；
 *  - `KernelEnv`：唯一允许触碰 `process.env` 的类（`boundary:check` 规则 8 机检）；
 *  - 调用方只写 `KernelEnv.raw(ENV.repoMap)` 这类带类型的读取，变量名拼错 = 编译错。
 *
 * 读取**不缓存**：测试与宿主仍可在运行期改 `process.env`（既有判据依赖这一点）；
 * 需要快照语义的调用方自己取 `KernelEnv.current()` 保存。
 */
export const ENV = {
  agentsSkills: 'OMNI_AGENTS_SKILLS',
  allowLocalNative: 'OMNI_ALLOW_LOCAL_NATIVE',
  allowRemotePlugins: 'OMNI_ALLOW_REMOTE_PLUGINS',
  approvalSuspend: 'OMNI_APPROVAL_SUSPEND',
  browserEngine: 'OMNI_BROWSER_ENGINE',
  cacheHitWarn: 'OMNI_CACHE_HIT_WARN',
  cdpEndpoint: 'OMNI_CDP_ENDPOINT',
  chromePath: 'OMNI_CHROME_PATH',
  cliBin: 'OMNI_CLI_BIN',
  containerBin: 'OMNI_CONTAINER_BIN',
  containerImage: 'OMNI_CONTAINER_IMAGE',
  contextShapers: 'OMNI_CONTEXT_SHAPERS',
  contextWindow: 'OMNI_CONTEXT_WINDOW',
  egressAllowHosts: 'OMNI_EGRESS_ALLOW_HOSTS',
  egressAllowPorts: 'OMNI_EGRESS_ALLOW_PORTS',
  egressAllowPrivate: 'OMNI_EGRESS_ALLOW_PRIVATE',
  egressProxy: 'OMNI_EGRESS_PROXY',
  embedBatch: 'OMNI_EMBED_BATCH',
  embedPreload: 'OMNI_EMBED_PRELOAD',
  embeddingCacheDir: 'OMNI_EMBEDDING_CACHE_DIR',
  embeddingOffline: 'OMNI_EMBEDDING_OFFLINE',
  ffmpegPath: 'OMNI_FFMPEG_PATH',
  ffprobePath: 'OMNI_FFPROBE_PATH',
  gcKeep: 'OMNI_GC_KEEP',
  gcMaxAgeDays: 'OMNI_GC_MAX_AGE_DAYS',
  gcMaxBytes: 'OMNI_GC_MAX_BYTES',
  hfEndpoint: 'OMNI_HF_ENDPOINT',
  home: 'OMNI_HOME',
  intentPolicy: 'OMNI_INTENT_POLICY',
  logLevel: 'OMNI_LOG_LEVEL',
  longHorizon: 'OMNI_LONG_HORIZON',
  longHorizonTask: 'OMNI_LONG_HORIZON_TASK',
  longHorizonVerify: 'OMNI_LONG_HORIZON_VERIFY',
  loopMaxMs: 'OMNI_LOOP_MAX_MS',
  loopSoftMs: 'OMNI_LOOP_SOFT_MS',
  loopguard: 'OMNI_LOOPGUARD',
  maintenance: 'OMNI_MAINTENANCE',
  maintenanceIntervalHours: 'OMNI_MAINTENANCE_INTERVAL_HOURS',
  maxOutputTokens: 'OMNI_MAX_OUTPUT_TOKENS',
  mcpAllowToolChanges: 'OMNI_MCP_ALLOW_TOOL_CHANGES',
  mcpAllowlist: 'OMNI_MCP_ALLOWLIST',
  mcpProtocol: 'OMNI_MCP_PROTOCOL',
  mcpRequestStateSecret: 'OMNI_MCP_REQUEST_STATE_SECRET',
  mcpServeProtocol: 'OMNI_MCP_SERVE_PROTOCOL',
  mcpTokensFile: 'OMNI_MCP_TOKENS_FILE',
  memoryForgetting: 'OMNI_MEMORY_FORGETTING',
  memoryGovernance: 'OMNI_MEMORY_GOVERNANCE',
  memoryPrimer: 'OMNI_MEMORY_PRIMER',
  memoryTrustedOnly: 'OMNI_MEMORY_TRUSTED_ONLY',
  modelRequestTimeoutMs: 'OMNI_MODEL_REQUEST_TIMEOUT_MS',
  nativeTokenAccounting: 'OMNI_NATIVE_TOKEN_ACCOUNTING',
  networkAllow: 'OMNI_NETWORK_ALLOW',
  planningGuard: 'OMNI_PLANNING_GUARD',
  planningMinActions: 'OMNI_PLANNING_MIN_ACTIONS',
  planningMinChars: 'OMNI_PLANNING_MIN_CHARS',
  pluginRequireOsSandbox: 'OMNI_PLUGIN_REQUIRE_OS_SANDBOX',
  pluginRequireSignature: 'OMNI_PLUGIN_REQUIRE_SIGNATURE',
  pluginWorkerPermission: 'OMNI_PLUGIN_WORKER_PERMISSION',
  provenanceGuard: 'OMNI_PROVENANCE_GUARD',
  registryUrl: 'OMNI_REGISTRY_URL',
  repoMap: 'OMNI_REPO_MAP',
  repoMapTtlMs: 'OMNI_REPO_MAP_TTL_MS',
  review: 'OMNI_REVIEW',
  reviewBlock: 'OMNI_REVIEW_BLOCK',
  reviewModel: 'OMNI_REVIEW_MODEL',
  sandboxStrict: 'OMNI_SANDBOX_STRICT',
  selfVerifyTimeoutMs: 'OMNI_SELF_VERIFY_TIMEOUT_MS',
  semanticRecall: 'OMNI_SEMANTIC_RECALL',
  sessionsDir: 'OMNI_SESSIONS_DIR',
  shellPolicy: 'OMNI_SHELL_POLICY',
  skillBudgetChars: 'OMNI_SKILL_BUDGET_CHARS',
  ssrfStrict: 'OMNI_SSRF_STRICT',
  tmpDir: 'OMNI_TMP_DIR',
  toolDomainLocks: 'OMNI_TOOL_DOMAIN_LOCKS',
  toolExposure: 'OMNI_TOOL_EXPOSURE',
  turnSoftTokenBudget: 'OMNI_TURN_SOFT_TOKEN_BUDGET',
  turnTokenBudget: 'OMNI_TURN_TOKEN_BUDGET',
  vecCache: 'OMNI_VEC_CACHE',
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
