import type { AppendOnlyEventLog } from "../appendOnlyEventLog.ts";
import type { SessionRecorder } from "../sessionRecorder.ts";

/** 回合开场依赖（Agent 的私有能力以回调注入，避免把 Agent 推过行数/方法数上限）。 */
export interface AgentTurnSetupDeps {
  /** 打开/初始化会话。 */
  openSession(
    recorder: SessionRecorder,
    eventLog: AppendOnlyEventLog,
    prompt: string,
    sessionId: string,
    mode: 'run' | 'resume' | 'fork',
  ): void;
  /** 复杂任务强制规划指令。 */
  requirePlanning(prompt: string, recorder: SessionRecorder): void;
  /**
   * 悬空工具调用的效果解释（可选）：接效果日志，把「状态未知」细化为
   * completed-without-result / retry-safe-idempotent / unknown-side-effect。
   */
  resolveInterrupted?(call: { readonly callId: string; readonly name: string }): string | undefined;
  /**
   * 长时程任务开场（可选，2026-10-24）：复杂任务或显式开关时 ensure 状态件，
   * 并把**极简** primer 注入 system（不塞回历史）。
   * @param prompt 本轮生效的用户提示。
   * @param recorder 会话记录器（primer 写成 system 事件）。
   * @param sessionId 会话 id（状态件按会话派生稳定 slug）。
   * @returns 无返回值。
   */
  beginLongHorizon?(prompt: string, recorder: SessionRecorder, sessionId: string): void;
}
