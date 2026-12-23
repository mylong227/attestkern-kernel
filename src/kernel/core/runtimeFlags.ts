import { ENV } from '../../contracts/ports/config/envName.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import {
EnforcementModeResolver,
type EnforcementMode,
} from './turn/enforcementModeResolver.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { ToolExposurePlanner, type ToolExposureMode } from './toolExposurePlanner.ts';

/** 直接构造核心服务时与启动切片共用的策略缺省值。 */
export const DEFAULT_RUNTIME_POLICY = Object.freeze({
  loopGuardEnabled: true,
  loopMaxMs: 8 * 60 * 60_000,
  loopSoftMs: 30 * 60_000,
  skillBudgetChars: 12_000,
  turnTokenBudget: 0,
});

/** 已解析的控制项由启动层注入，旧开关也在构造时固定。 */
export class RuntimeFlags implements RuntimeFlagsPort {
  public constructor(
    env: Readonly<NodeJS.ProcessEnv>,
    private readonly policy: Pick<RuntimeFlagsPort, keyof typeof DEFAULT_RUNTIME_POLICY> &
      Partial<Pick<RuntimeFlagsPort, 'maxOutputTokens' | 'softTokenBudget' | 'contextWindow'>>,
  ) {
    this.toolExposureMode = ToolExposurePlanner.modeFromEnv(env);
    this.trustedMemoryOnly = env[ENV.memoryTrustedOnly] === '1';
    this.memoryPrimerEnabled = env[ENV.memoryPrimer] === '1';
    this.repoMapEnabled = env[ENV.repoMap] !== '0';
    this.reviewBlock = env[ENV.reviewBlock] === '1';
    this.contextShapersEnabled = env[ENV.contextShapers] !== '0';
    this.planningGuardEnabled = env[ENV.planningGuard] !== '0';
    this.provenanceGuard = RuntimeFlags.provenanceMode(env[ENV.provenanceGuard]);
    const integers = new Map<string, number>();
    for (const [name, raw] of Object.entries(env)) {
      const value = RuntimeFlags.int(raw);
      if (value !== undefined) integers.set(name, value);
    }
    this.int = (name, fallback) => integers.get(name) ?? fallback;
  }

  public static resolve(injected: RuntimeFlagsPort | undefined): RuntimeFlagsPort {
    return injected ?? new RuntimeFlags({}, DEFAULT_RUNTIME_POLICY);
  }

  /** 工具暴露模式（`ATTESTKERN_TOOL_EXPOSURE`：off/monotonic/plan；缺省 plan）。 */
  public readonly toolExposureMode: ToolExposureMode;

  /** 长期记忆只注入可信事实（`ATTESTKERN_MEMORY_TRUSTED_ONLY=1`）。 */
  public readonly trustedMemoryOnly: boolean;

  /** 会话开场注入长期记忆 primer（`ATTESTKERN_MEMORY_PRIMER=1`）。 */
  public readonly memoryPrimerEnabled: boolean;

  public get skillBudgetChars(): number {
    return this.policy.skillBudgetChars;
  }

  /**
   * 读取正整数环境变量（非法/未配置回退默认）。
   * @param name 环境变量名。
   * @param fallback 默认值。
   * @returns 生效值。
   */
  public readonly int: RuntimeFlagsPort['int'];

  /** repo-map 注入（缺省开；`ATTESTKERN_REPO_MAP=0` 关）。 */
  public readonly repoMapEnabled: boolean;

  /** reviewer 阻断（缺省 advisory；`ATTESTKERN_REVIEW_BLOCK=1` 阻断）。 */
  public readonly reviewBlock: boolean;

  /** 上下文削减（缺省开；`ATTESTKERN_CONTEXT_SHAPERS=0` 关）。 */
  public readonly contextShapersEnabled: boolean;

  /** 规划强制（缺省开；`ATTESTKERN_PLANNING_GUARD=0` 关）。 */
  public readonly planningGuardEnabled: boolean;

  public get loopGuardEnabled(): boolean {
    return this.policy.loopGuardEnabled;
  }

  public get loopMaxMs(): number {
    return this.policy.loopMaxMs;
  }

  public get loopSoftMs(): number {
    return this.policy.loopSoftMs;
  }

  public get maxOutputTokens(): number | undefined {
    return this.policy.maxOutputTokens;
  }

  public get turnTokenBudget(): number {
    return this.policy.turnTokenBudget;
  }

  public get softTokenBudget(): number | undefined {
    return this.policy.softTokenBudget;
  }

  public get contextWindow(): number | undefined {
    return this.policy.contextWindow;
  }

  /**
   * 来源追踪模式：`1/true` enforce、`0/false` off、其它按三态解析。
   * @returns 生效模式。
   */
  public readonly provenanceGuard: EnforcementMode;

  private static provenanceMode(raw: string | undefined): EnforcementMode {
    if (raw === undefined || raw === '') return 'off';
    if (raw === '1' || raw === 'true') return 'enforce';
    if (raw === '0' || raw === 'false') return 'off';
    return EnforcementModeResolver.modeOf(raw);
  }

  /**
   * 读取整数型环境限制（唯一实现；原 `LimitEnv` 归并于此）。
   *
   * 未配置 / 空串 / 非整数 / 小于 `min` 一律回落 `fallback` 并 warn；绝不因坏环境变量
   * 让服务以危险口径运行。
   *
   * @param name 环境变量名。
   * @param fallback 回退值。
   * @param min 允许的最小值（含）；缺省 1。
   * @param env 环境表（必填：组合根/配置层传 `KernelEnv.current()`，测试注入；阶段4-d-5 起
   *   不再缺省读进程 env，调用点必须显式声明环境来源）。
   * @returns 生效的整数限制。
   */
  public static intEnv(
    name: string,
    fallback: number,
    min: number,
    env: NodeJS.ProcessEnv,
    diagnostics?: Pick<HostLogger, 'warn'>,
  ): number {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) {
      diagnostics?.warn('limitEnv.invalid', { name, raw, fallback });
      return fallback;
    }
    return parsed;
  }

  private static int(raw: string | undefined): number | undefined {
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
  }
}
