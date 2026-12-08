import type { ContextCacheReadout } from '../../../contracts/ports/composition/contextCacheReadout.ts';
import type { StepRunner } from '../stepRunner.ts';

/**
 * M88 逐步读数捕获器（`TurnRunner` 的缓存读数账本抽出）。
 *
 * 口径：每步**确有新请求完成**才捕获（`StepRunner.completedRequests` 闸门）——预算熔断等
 * 半途返回时 `usageOfLastStep`/`contextOfLastStep` 仍是上一步的值，直接捕获会重复入账虚增 Σ；
 * 失败回合已完成步骤的读数保留在账本里（`Agent` 收尾统一冲账）。消息/工具/间隔信号有则带，
 * 「没测到」如实缺省、不臆造 0。
 */
export class TurnReadoutCapture {
  /** 本回合逐步捕获的读数（可变数组 + 读时快照——二轮 P3-4 消除逐步展开拷贝）。 */
  private readonly entries: ContextCacheReadout[] = [];

  /** 已捕获读数对应的完成请求序号（捕获闸门：半途返回不得重复入账上一步读数）。 */
  private capturedRequests = 0;

  /** 步执行器（闸门与读数来源）。 */
  private readonly stepRunner: StepRunner;

  /**
   * @param stepRunner 步执行器（读数与完成请求序号来源）。
   */
  public constructor(stepRunner: StepRunner) {
    this.stepRunner = stepRunner;
  }

  /** 本回合已捕获读数的快照（`Agent` 收尾统一冲账，单消费者）。 */
  public get all(): readonly ContextCacheReadout[] {
    return this.entries.slice();
  }

  /** 回合起点复位（TurnRunner 实例虽每回合新建，这里仍是防御性复位）。 */
  public reset(): void {
    this.entries.length = 0;
    this.capturedRequests = 0;
  }

  /**
   * 捕获本步缓存读数：只在**确有新请求完成**时入列。
   * @returns 无返回值（无可捕获读数时静默返回）。
   */
  public capture(): void {
    const completed = this.stepRunner.completedRequests;
    if (completed === this.capturedRequests) {
      return;
    }
    this.capturedRequests = completed;
    const context = this.stepRunner.contextOfLastStep;
    const usage = this.stepRunner.usageOfLastStep;
    if (context === undefined && usage === undefined) {
      return;
    }
    const gapMs = this.stepRunner.gapOfLastStep;
    this.entries.push({
      recordedAtMs: Date.now(),
      ...(context?.prefixReuseRatio !== undefined
        ? { prefixReuseRatio: context.prefixReuseRatio }
        : {}),
      ...(context?.toolsPrefixReuseRatio !== undefined
        ? { toolsPrefixReuseRatio: context.toolsPrefixReuseRatio }
        : {}),
      ...(usage?.promptTokens !== undefined ? { promptTokens: usage.promptTokens } : {}),
      ...(usage?.cachedPromptTokens !== undefined
        ? { cachedPromptTokens: usage.cachedPromptTokens }
        : {}),
      ...(gapMs !== undefined ? { gapMs } : {}),
    });
  }
}
