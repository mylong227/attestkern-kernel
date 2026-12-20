import { ENV } from '../../contracts/ports/config/envName.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import {
EnforcementModeResolver,
type EnforcementMode,
} from '../security/enforcementModeResolver.ts';
import { log } from '../util/logger.ts';
import { ToolExposurePlanner, type ToolExposureMode } from './toolExposurePlanner.ts';

const HOUR_MS = 60 * 60 * 1000;

/** 组合根唯一读取点语义的确定性空表：缺注入的夹具/嵌入方一律按全默认口径解析。 */
const EMPTY_ENV: NodeJS.ProcessEnv = Object.freeze({}) as NodeJS.ProcessEnv;

/**
 * 核心循环运维开关（`ATTESTKERN_*`）的唯一解析处。
 *
 * 这些旋钮不进用户配置 schema（与既有先例一致），但散落在 Agent / 上下文 / 工具执行 /
 * 失控检测里各读一次会让「默认值」与「关闭语义」出现多份口径。本类把键名、默认值与
 * 解析规则收在一处；调用方只读语义化属性，不再直接碰进程环境。
 */
export class RuntimeFlags {
  private constructor(private readonly env: NodeJS.ProcessEnv) {}

  /**
   * 从环境表构造（组合根/测试显式传入；阶段4-d-5：core 不再自行读进程 env）。
   * @param env 环境变量源（组合根传 `KernelEnv.current()`，测试注入独立环境表）。
   * @returns 标志解析器。
   */
  public static fromProcess(env: NodeJS.ProcessEnv): RuntimeFlags {
    return new RuntimeFlags(Object.freeze({ ...env }));
  }

  /**
   * 从注入快照取运维旋钮（阶段 1 / M1；阶段4-d-5 兜底改确定性空表）。
   *
   * 组合根在 `createRuntime` 里调用 {@link fromProcess} 解析一次并注入 `runtime.flags`；核心
   * 消费者一律经本方法读取该快照——**不再自行 `fromProcess()` 重读 env**。仅当调用方注入了
   * 不完整的组合根（单测夹具 / 直接构造 `AttestRuntime` 的嵌入方）时，按**确定性空表**解析：
   * 全部旋钮落 schema 默认值，进程 env 变化不再暗改主循环（嵌入方要生效旋钮请注入 flags）。
   * @param injected 组合根注入的快照（可缺省）。
   * @returns 生效的快照。
   */
  public static resolve(injected: RuntimeFlagsPort | undefined): RuntimeFlagsPort {
    return injected ?? RuntimeFlags.fromProcess(EMPTY_ENV);
  }

  /** 工具暴露模式（`ATTESTKERN_TOOL_EXPOSURE`：off/monotonic/plan；缺省 plan）。 */
  public get toolExposureMode(): ToolExposureMode {
    return ToolExposurePlanner.modeFromEnv(this.env);
  }

  /** 长期记忆只注入可信事实（`ATTESTKERN_MEMORY_TRUSTED_ONLY=1`）。 */
  public get trustedMemoryOnly(): boolean {
    return this.env[ENV.memoryTrustedOnly] === '1';
  }

  /** 会话开场注入长期记忆 primer（`ATTESTKERN_MEMORY_PRIMER=1`）。 */
  public get memoryPrimerEnabled(): boolean {
    return this.env[ENV.memoryPrimer] === '1';
  }

  /** 技能渲染预算（字符；未配置/非法 ⇒ 12,000）。 */
  public get skillBudgetChars(): number {
    return RuntimeFlags.int(this.env[ENV.skillBudgetChars], 12_000);
  }

  /**
   * 读取正整数环境变量（非法/未配置回退默认）。
   * @param name 环境变量名。
   * @param fallback 默认值。
   * @returns 生效值。
   */
  public int(name: string, fallback: number): number {
    return RuntimeFlags.int(this.env[name], fallback);
  }

  /** repo-map 注入（缺省开；`ATTESTKERN_REPO_MAP=0` 关）。 */
  public get repoMapEnabled(): boolean {
    return this.env[ENV.repoMap] !== '0';
  }

  /** reviewer 阻断（缺省 advisory；`ATTESTKERN_REVIEW_BLOCK=1` 阻断）。 */
  public get reviewBlock(): boolean {
    return this.env[ENV.reviewBlock] === '1';
  }

  /** 上下文削减（缺省开；`ATTESTKERN_CONTEXT_SHAPERS=0` 关）。 */
  public get contextShapersEnabled(): boolean {
    return this.env[ENV.contextShapers] !== '0';
  }

  /** 规划强制（缺省开；`ATTESTKERN_PLANNING_GUARD=0` 关）。 */
  public get planningGuardEnabled(): boolean {
    return this.env[ENV.planningGuard] !== '0';
  }

  /** 失控检测（缺省开；`ATTESTKERN_LOOPGUARD=0` 关）。 */
  public get loopGuardEnabled(): boolean {
    return this.env[ENV.loopguard] !== '0';
  }

  /**
   * 硬时限（缺省 8h）。
   *
   * `0` = **显式关闭**（运维写 0 是明确意图）；未配置/空串 = 缺省；
   * 非法值（非数字/负数/小数）= **fail-closed 回退缺省并告警**——写错单位（如 `8h`）
   * 不得静默关掉这个安全阀（2026-12-12 CR R4/p13-4：同类的 `intEnv` 早已这么判，
   * 只有安全阀落在危险一侧）。
   */
  public get loopMaxMs(): number {
    return RuntimeFlags.durationOrOff(ENV.loopMaxMs, this.env[ENV.loopMaxMs], 8 * HOUR_MS);
  }

  /** 软时限（缺省 30min；语义同 {@link loopMaxMs}：0 = 显式关闭，坏值回退缺省并告警）。 */
  public get loopSoftMs(): number {
    return RuntimeFlags.durationOrOff(ENV.loopSoftMs, this.env[ENV.loopSoftMs], 30 * 60_000);
  }

  /** 单次输出上限（未配置/非法/<=0 ⇒ undefined）。 */
  public get maxOutputTokens(): number | undefined {
    return RuntimeFlags.optionalPositiveInt(this.env[ENV.maxOutputTokens]);
  }

  /** 回合 token 硬预算（未配置/非法/<=0 ⇒ 0）。 */
  public get turnTokenBudget(): number {
    return RuntimeFlags.optionalPositiveInt(this.env[ENV.turnTokenBudget]) ?? 0;
  }

  /** 回合 token 软预算（未配置 ⇒ undefined，由调用方取缺省）。 */
  public get softTokenBudget(): number | undefined {
    const raw = this.env[ENV.turnSoftTokenBudget];
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  }

  /** 上下文窗口覆盖（未配置/非法 ⇒ undefined）。 */
  public get contextWindow(): number | undefined {
    return RuntimeFlags.optionalPositiveInt(this.env[ENV.contextWindow]);
  }

  /**
   * 来源追踪模式：`1/true` enforce、`0/false` off、其它按三态解析。
   * @returns 生效模式。
   */
  public get provenanceGuard(): EnforcementMode {
    const raw = this.env[ENV.provenanceGuard];
    if (raw === undefined || raw === '') return 'off';
    if (raw === '1' || raw === 'true') return 'enforce';
    if (raw === '0' || raw === 'false') return 'off';
    return EnforcementModeResolver.modeOf(raw);
  }

  /**
   * 可选正整数解析。
   * @param raw 原始值。
   * @returns 正整数；未配置/非法/<=0 时为 undefined。
   */
  private static optionalPositiveInt(raw: string | undefined): number | undefined {
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
  }

  /**
   * 非负整数解析（缺省值在未配置/非法时生效；0 保留为关闭）。
   * @param raw 原始值。
   * @param fallback 缺省值。
   * @returns 生效值。
   */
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
  ): number {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) {
      log.warn('limitEnv.invalid', { name, raw, fallback });
      return fallback;
    }
    return parsed;
  }

  private static int(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  /**
   * 时限类环境变量解析（安全阀专用，fail-closed）。
   *
   * 与 `intEnv` 同一条纪律（坏配置回退缺省并 warn），区别只在「0 = 显式关闭」这一档：
   * 非法值**不**变成「关闭」，而是回退缺省并 warn。
   * 为什么（2026-12-12 CR R4/p13-4）：旧实现把 `ATTESTKERN_LOOP_MAX_MS=8h` 之类的
   * 笔误解析成 0 → 硬时限静默关闭，服务以「永不超时」的危险口径运行，且没有任何告警。
   * @param name 环境变量名（告警用）。
   * @param raw 原始值。
   * @param fallback 缺省值（毫秒）。
   * @returns 生效值：0 = 显式关闭；正数 = 时限；坏值/未配置 = fallback。
   */
  private static durationOrOff(name: string, raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
      log.warn('runtimeFlags.invalid_duration', { name, raw, fallback });
      return fallback;
    }
    return value === 0 ? 0 : value;
  }
}
