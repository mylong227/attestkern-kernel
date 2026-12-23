import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';
import type { ToolResultRecorderDeps } from '../stepTypes/toolResultRecorderDeps.ts';
import { REPO_MAP_INVALIDATING_TOOLS } from '../toolGate.ts';
import type { ToolCallPairing } from './toolCallPairing.ts';
import type { ToolResultPipelinePort } from '../stepTypes/toolResultPipelinePort.ts';
import type { ToolHookContext } from "./toolResultRecorder/toolHookContext.ts";
export type { ToolHookContext } from "./toolResultRecorder/toolHookContext.ts";

/**
 * 工具结果落地协作者（从 `StepToolExecutor` 抽出，控制类行数预算）。
 *
 * 职责：结果横切管线（打码/外溢/注入隔离/沙箱标注/附件外置/监督上报）→ 暂存配对，
 * 回滚墓碑，post 钩子的异常隔离，写类工具成功后的 repo-map 失效。执行编排仍在
 * `StepToolExecutor`；本类不改写结果，只负责「已经发生的事怎么落账」。
 */
export class ToolResultRecorder {
  /**
   * @param deps 单步依赖（钩子/监督/工作区）。
   * @param pipeline 结果横切管线。
   * @param pairing 暂存/配对真源。
   */
  public constructor(
    private readonly deps: ToolResultRecorderDeps,
    private readonly pipeline: ToolResultPipelinePort,
    private readonly pairing: ToolCallPairing,
  ) {}

  /**
   * 记录工具结果：横切处理交给结果管线，本方法只负责暂存事件动作。
   * @param toolName 工具名（外溢与监督上报用）。
   * @param result 原始工具结果。
   * @param sessionId 会话 id（外溢后端定位用）。
   * @returns 记录完成后的 Promise。
   */
  public async record(toolName: string, result: ToolResult, sessionId: string): Promise<void> {
    const prepared = await this.pipeline.prepare(toolName, result, sessionId);
    this.pairing.stageResult(prepared.result, prepared.files);
  }

  /**
   * 落回滚墓碑事件（成功回滚专用：事件流已截断，不能再落普通 tool_result）。
   * @param call 发起回滚的工具调用。
   * @param result 回滚工具的成功结果（note 取 output）。
   * @param sessionId 会话 id（日志归因）。
   * @returns 无返回值。
   */
  public rollbackTombstone(call: ToolCall, result: ToolResult, sessionId: string): void {
    const note =
      result.output ?? result.error ?? HarnessTexts.runtime('rollbackNote', { callId: call.id });
    this.pairing.stageRollback(call.id, result.ok, note);
    // 成功回滚已还原工作区：此前累积的 turn_diff 快照不再代表磁盘事实，且
    // changedCount 会驱动回合末验证/引用检查对已还原的工作区误跑。失效到本回合 reset。
    if (result.ok) this.deps.turnDiff?.invalidate(sessionId);
    this.pairing.diagnostics?.info('tool.rollback.tombstone', { tool: call.name, callId: call.id, sessionId });
    this.deps.supervisor?.report(call.name, result.ok ? 'success' : 'failure', note);
  }

  /**
   * 跑 post 钩子并隔离其异常（副作用已落地，钩子失败绝不改写结果）。
   * @param hookContext 钩子上下文。
   * @param call 工具调用（日志归因用）。
   * @param result 工具真实结果（原样交给钩子）。
   * @returns 无返回值。
   */
  public async postHook(
    hookContext: ToolHookContext,
    call: ToolCall,
    result: ToolResult,
  ): Promise<void> {
    if (this.deps.hooks === undefined) {
      return;
    }
    try {
      await this.deps.hooks.post(hookContext, result);
    } catch (hookError) {
      const message = ErrorMessage.of(hookError);
      this.pairing.diagnostics?.warn('tool.hook.post.failed', { tool: call.name, callId: call.id, error: message });
    }
  }

  /**
   * U4：**明确会写工作区文件**的工具成功后主动失效 repo-map 缓存（软失效）。
   *
   * 不用 `MUTATING_TOOLS`：后者含 shell / run_code / 子代理等「可能写盘但不可预知改了哪些
   * 文件」的工具，一次成功会触发全仓重读 + SHA1（本机 1.0–2.4 s）。这类工具交给
   * `fs.watch` 脏标记 + TTL 复核；只有 `REPO_MAP_INVALIDATING_TOOLS` 立即失效。
   * @param call 已执行的工具调用。
   * @param result 该调用的结果（只读 ok）。
   * @returns 无返回值（失败静默）。
   */
  public invalidateRepoMap(call: ToolCall, result: { ok: boolean }): void {
    if (this.deps.workspaceRoot === undefined) {
      return;
    }
    if (!result.ok) {
      return;
    }
    if (!REPO_MAP_INVALIDATING_TOOLS.has(call.name)) {
      return;
    }
    try {
      this.deps.repoMapContext.invalidate(this.deps.workspaceRoot);
    } catch {
      // 缓存失效失败不影响主流程
    }
  }
}
