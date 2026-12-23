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
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';
export type { EffectDecisionRecord } from "./effectExecutor/effectDecisionRecord.ts";
export { EffectDeniedError } from "./effectExecutor/effectDeniedError.ts";
export type { EffectExecutorOptions } from "./effectExecutor/effectExecutorOptions.ts";
export type { EffectKind } from "./effectExecutor/effectKind.ts";
export type { EffectRequest } from "./effectExecutor/effectRequest.ts";

import type { EffectRequest } from "./effectExecutor/effectRequest.ts";
import type { EffectDecisionRecord } from "./effectExecutor/effectDecisionRecord.ts";
import { EffectDeniedError } from "./effectExecutor/effectDeniedError.ts";
import type { EffectExecutorOptions } from "./effectExecutor/effectExecutorOptions.ts";

/** 统一副作用门面（无状态，可复用）。 */
export class EffectExecutor {
  /**
   * @param options 沙箱与审计出口。
   */
  public constructor(private readonly options: EffectExecutorOptions = {}, private readonly diagnostics?: Pick<HostLogger, 'info'>) {}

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
      const reason = '副作用缺少沙箱裁决端口';
      this.record({ ...request, allowed: false, reason });
      throw new EffectDeniedError(request, reason, undefined);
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
    if (targets.length === 0) {
      throw new EffectDeniedError({ kind: 'file_write', target: '', purpose, sessionId }, '写入目标不能为空', undefined);
    }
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
    this.diagnostics?.info('effect.decision', {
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
