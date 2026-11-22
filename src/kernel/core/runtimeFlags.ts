import {
  EnforcementModeResolver,
  type EnforcementMode,
} from '../security/enforcementModeResolver.ts';
import { log } from '../util/logger.ts';
import { KernelEnv } from '../config/kernelEnv.ts';

const HOUR_MS = 60 * 60 * 1000;

/**
 * 核心循环运维开关（`OMNI_*`）的唯一解析处。
 *
 * 这些旋钮不进用户配置 schema（与既有先例一致），但散落在 Agent / 上下文 / 工具执行 /
 * 失控检测里各读一次会让「默认值」与「关闭语义」出现多份口径。本类把键名、默认值与
 * 解析规则收在一处；调用方只读语义化属性，不再直接碰进程环境。
 */
export class RuntimeFlags {
  private constructor(private readonly env: NodeJS.ProcessEnv) {}

  /** 进程环境快照引用（唯一读取点）。 */
  private static readonly PROCESS_ENV: NodeJS.ProcessEnv = KernelEnv.current();

  /**
   * 从进程环境构造（测试可注入独立环境表）。
   * @param env 环境变量源。
   * @returns 标志解析器。
   */
  public static fromProcess(env: NodeJS.ProcessEnv = RuntimeFlags.PROCESS_ENV): RuntimeFlags {
    return new RuntimeFlags(env);
  }

  /** 长期记忆只注入可信事实（`OMNI_MEMORY_TRUSTED_ONLY=1`）。 */
  public get trustedMemoryOnly(): boolean {
    return this.env['OMNI_MEMORY_TRUSTED_ONLY'] === '1';
  }

  /** 会话开场注入长期记忆 primer（`OMNI_MEMORY_PRIMER=1`）。 */
  public get memoryPrimerEnabled(): boolean {
    return this.env['OMNI_MEMORY_PRIMER'] === '1';
  }

  /** 技能渲染预算（字符；未配置/非法 ⇒ 12,000）。 */
  public get skillBudgetChars(): number {
    return RuntimeFlags.int(this.env['OMNI_SKILL_BUDGET_CHARS'], 12_000);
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

  /** repo-map 注入（缺省开；`OMNI_REPO_MAP=0` 关）。 */
  public get repoMapEnabled(): boolean {
    return this.env['OMNI_REPO_MAP'] !== '0';
  }

  /** reviewer 阻断（缺省 advisory；`OMNI_REVIEW_BLOCK=1` 阻断）。 */
  public get reviewBlock(): boolean {
    return this.env['OMNI_REVIEW_BLOCK'] === '1';
  }

  /** 上下文削减（缺省开；`OMNI_CONTEXT_SHAPERS=0` 关）。 */
  public get contextShapersEnabled(): boolean {
    return this.env['OMNI_CONTEXT_SHAPERS'] !== '0';
  }

  /** 规划强制（缺省开；`OMNI_PLANNING_GUARD=0` 关）。 */
  public get planningGuardEnabled(): boolean {
    return this.env['OMNI_PLANNING_GUARD'] !== '0';
  }

  /** 失控检测（缺省开；`OMNI_LOOPGUARD=0` 关）。 */
  public get loopGuardEnabled(): boolean {
    return this.env['OMNI_LOOPGUARD'] !== '0';
  }

  /** 硬时限（缺省 8h；非法/<=0 视为关闭）。 */
  public get loopMaxMs(): number {
    return RuntimeFlags.positiveOrZero(this.env['OMNI_LOOP_MAX_MS'], 8 * HOUR_MS);
  }

  /** 软时限（缺省 30min；非法/<=0 视为关闭）。 */
  public get loopSoftMs(): number {
    return RuntimeFlags.positiveOrZero(this.env['OMNI_LOOP_SOFT_MS'], 30 * 60_000);
  }

  /** 单次输出上限（未配置/非法/<=0 ⇒ undefined）。 */
  public get maxOutputTokens(): number | undefined {
    return RuntimeFlags.optionalPositiveInt(this.env['OMNI_MAX_OUTPUT_TOKENS']);
  }

  /** 回合 token 硬预算（未配置/非法/<=0 ⇒ 0）。 */
  public get turnTokenBudget(): number {
    return RuntimeFlags.optionalPositiveInt(this.env['OMNI_TURN_TOKEN_BUDGET']) ?? 0;
  }

  /** 回合 token 软预算（未配置 ⇒ undefined，由调用方取缺省）。 */
  public get softTokenBudget(): number | undefined {
    const raw = this.env['OMNI_TURN_SOFT_TOKEN_BUDGET'];
    if (raw === undefined || raw === '') return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  }

  /** 上下文窗口覆盖（未配置/非法 ⇒ undefined）。 */
  public get contextWindow(): number | undefined {
    return RuntimeFlags.optionalPositiveInt(this.env['OMNI_CONTEXT_WINDOW']);
  }

  /**
   * 来源追踪模式：`1/true` enforce、`0/false` off、其它按三态解析。
   * @returns 生效模式。
   */
  public get provenanceGuard(): EnforcementMode {
    const raw = this.env['OMNI_PROVENANCE_GUARD'];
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
   * @param env 环境表（测试可注入；缺省进程环境）。
   * @returns 生效的整数限制。
   */
  public static intEnv(
    name: string,
    fallback: number,
    min = 1,
    env: NodeJS.ProcessEnv = RuntimeFlags.PROCESS_ENV,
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

  private static positiveOrZero(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  }
}
