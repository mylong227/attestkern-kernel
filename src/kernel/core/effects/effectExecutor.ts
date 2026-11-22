/**
 * 统一副作用执行门面（非工具路径）。
 *
 * 工具调用本来就走 `ToolExecutionGate`（审批 + 沙箱 + 授权）；但内核里还有几条
 * **非工具副作用**：长时程验证命令、workflow 隔离提交。它们此前各自手写
 * `sandbox.check(...) → 执行`，容易在新增路径时漏掉裁决或审计。
 *
 * `EffectExecutor` 把「裁决 → 审计 → 执行」收成同一契约：
 *  - 所有受管副作用先 `approve()`（沙箱拒绝即抛 `EffectDeniedError`）；
 *  - 每次裁决经 `onDecision` 或 `logger` 留痕（purpose / kind / target / decision）；
 *  - 执行体仍由调用方提供（`VerifyCommandRunner` / git apply 原样保留，不重写 spawn 逻辑）。
 *
 * 工具路径不重复包一层：`ShellTool` 已由 `ToolExecutionGate` 统一门禁，重复裁决只会
 * 让“同一命令两次 check”成为新的不一致源。
 */
import type { SandboxDenialCategory, SandboxPort } from '../../../contracts/ports/runtime/sandbox.ts';
import { log } from '../../util/logger.ts';

/** 受管副作用类别。 */
export type EffectKind = 'command' | 'file_write';

/** 一次裁决请求。 */
export interface EffectRequest {
  /** 副作用类别。 */
  readonly kind: EffectKind;
  /** 命令文本或绝对路径。 */
  readonly target: string;
  /** 人类可读目的（审计字段；不参与裁决）。 */
  readonly purpose: string;
  /** 会话 id（可选；审计关联用）。 */
  readonly sessionId?: string | undefined;
}

/** 裁决审计记录。 */
export interface EffectDecisionRecord extends EffectRequest {
  /** 是否放行。 */
  readonly allowed: boolean;
  /** 拒绝原因（allowed=false 时）。 */
  readonly reason?: string | undefined;
  /** 拒绝分类（allowed=false 时）。 */
  readonly category?: SandboxDenialCategory | undefined;
}

/** 副作用被拒绝（fail-closed；调用方按业务语义转成结果或错误）。 */
export class EffectDeniedError extends Error {
  /** 机读错误码。 */
  public readonly code = 'EFFECT_DENIED';
  /** 拒绝分类。 */
  public readonly category: SandboxDenialCategory | undefined;
  /** 拒绝原因。 */
  public readonly reason: string;

  /**
   * @param request 被拒绝的副作用请求。
   * @param reason 人类可读原因。
   * @param category 拒绝分类。
   */
  public constructor(
    public readonly request: EffectRequest,
    reason: string,
    category: SandboxDenialCategory | undefined,
  ) {
    super(`副作用被沙箱拒绝：${request.purpose} -> ${request.target}（${reason}）`);
    this.name = 'EffectDeniedError';
    this.reason = reason;
    this.category = category;
  }
}

/** 构造选项。 */
export interface EffectExecutorOptions {
  /** 沙箱端口；缺省 undefined = 不额外裁决（与历史行为一致）。 */
  readonly sandbox?: SandboxPort | undefined;
  /** 裁决审计回调（可选；缺省写 logger）。 */
  readonly onDecision?: ((record: EffectDecisionRecord) => void) | undefined;
}

/** 统一副作用门面（无状态，可复用）。 */
export class EffectExecutor {
  /**
   * @param options 沙箱与审计出口。
   */
  public constructor(private readonly options: EffectExecutorOptions = {}) {}

  /**
   * 裁决一个副作用；拒绝即抛 `EffectDeniedError`。
   *
   * @param request 副作用请求。
   * @returns 放行时无返回值。
   * @throws EffectDeniedError 沙箱拒绝。
   */
  public async approve(request: EffectRequest): Promise<void> {
    const sandbox = this.options.sandbox;
    if (sandbox === undefined) {
      this.record({ ...request, allowed: true });
      return;
    }
    const decision = await sandbox.check({ kind: request.kind, target: request.target });
    if (!decision.allowed) {
      this.record({
        ...request,
        allowed: false,
        reason: decision.reason,
        category: decision.category,
      });
      throw new EffectDeniedError(request, decision.reason, decision.category);
    }
    this.record({ ...request, allowed: true });
  }

  /**
   * 裁决后执行命令体（命令体负责真正的 spawn，门面不重写执行器）。
   *
   * @param request 命令请求（kind 固定 command）。
   * @param body 执行体。
   * @returns 执行体结果。
   * @throws EffectDeniedError 沙箱拒绝。
   */
  public async runCommand<T>(request: EffectRequest, body: () => Promise<T>): Promise<T> {
    await this.approve({ ...request, kind: 'command' });
    return await body();
  }

  /**
   * 逐路径裁决文件写入（全部通过才执行写入体）。
   *
   * @param targets 绝对路径列表。
   * @param purpose 审计目的。
   * @param body 写入体。
   * @param sessionId 可选会话 id。
   * @returns 写入体结果。
   * @throws EffectDeniedError 任一目标被拒绝。
   */
  public async writeFiles<T>(
    targets: readonly string[],
    purpose: string,
    body: () => Promise<T>,
    sessionId?: string,
  ): Promise<T> {
    for (const target of targets) {
      await this.approve({ kind: 'file_write', target, purpose, sessionId });
    }
    return await body();
  }

  /**
   * 记录裁决（回调优先，缺省 logger）。
   *
   * @param record 裁决记录。
   * @returns 无返回值。
   */
  private record(record: EffectDecisionRecord): void {
    if (this.options.onDecision !== undefined) {
      this.options.onDecision(record);
      return;
    }
    log.info('effect.decision', {
      kind: record.kind,
      purpose: record.purpose,
      target: record.target,
      allowed: record.allowed,
      ...(record.reason === undefined ? {} : { reason: record.reason }),
      ...(record.category === undefined ? {} : { category: record.category }),
      ...(record.sessionId === undefined ? {} : { sessionId: record.sessionId }),
    });
  }
}
